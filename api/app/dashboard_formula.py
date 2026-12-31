"""Bounded, safe cross-query formula parser and evaluator for dashboards.

[HUMAN REVIEW: HR-D6] Security-sensitive expression engine:
- Hand-written recursive-descent parser with zero dynamic code execution
  (no `eval`, no `exec`, no `ast.eval`).
- Allowed tokens: numeric literals, query refs `A`..`D` (matching
  `MAX_QUERIES_PER_WIDGET = 4`), binary `+ - * /`, unary `-`, parentheses,
  and functions `abs(x)`, `min(a, b)`, `max(a, b)`, `clamp(x, lo, hi)`.
- Hard bounds: max length `256` chars, max AST depth `12`, max node count `64`.
- Rejects unknown identifiers, strings, assignments, loops, and disallowed
  operators with structured `FormulaError(code, message, position)`.
- Division by zero, `NaN`, and `Infinity` coerce to `None` (JSON-safe `null`
  chart gap).
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Literal

MAX_FORMULA_LENGTH = 256
MAX_FORMULA_DEPTH = 12
MAX_FORMULA_NODES = 64
MAX_FORMULA_QUERY_REFS = 4
ALLOWED_QUERY_REFS: tuple[str, ...] = tuple(
    chr(ord("A") + i) for i in range(MAX_FORMULA_QUERY_REFS)
)

_ALLOWED_FUNCTIONS: dict[str, int] = {
    "abs": 1,
    "min": 2,
    "max": 2,
    "clamp": 3,
}

_DISALLOWED_OPERATORS = frozenset({"=", "<", ">", "!", "&", "|", "^", "%", "~", ";", ":"})


class FormulaError(Exception):
    """Structured error raised when parsing or evaluating a dashboard formula."""

    def __init__(self, code: str, message: str, position: int = 0) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.position = position

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "position": self.position,
        }


# ---------------------------------------------------------------------------
# Lexer
# ---------------------------------------------------------------------------

TokenKind = Literal[
    "NUMBER",
    "IDENT",
    "PLUS",
    "MINUS",
    "STAR",
    "SLASH",
    "LPAREN",
    "RPAREN",
    "COMMA",
    "EOF",
]


@dataclass(frozen=True)
class _Token:
    kind: TokenKind
    value: str
    position: int


def _tokenize(expr: str) -> list[_Token]:
    tokens: list[_Token] = []
    n = len(expr)
    i = 0

    while i < n:
        ch = expr[i]

        if ch.isspace():
            i += 1
            continue

        if ch == "+":
            tokens.append(_Token("PLUS", "+", i))
            i += 1
            continue
        if ch == "-":
            tokens.append(_Token("MINUS", "-", i))
            i += 1
            continue
        if ch == "*":
            if i + 1 < n and expr[i + 1] == "*":
                raise FormulaError(
                    "DISALLOWED_OPERATOR",
                    "Exponentiation operator '**' is not allowed.",
                    i,
                )
            tokens.append(_Token("STAR", "*", i))
            i += 1
            continue
        if ch == "/":
            if i + 1 < n and expr[i + 1] == "/":
                raise FormulaError(
                    "DISALLOWED_OPERATOR",
                    "Floor division operator '//' is not allowed.",
                    i,
                )
            tokens.append(_Token("SLASH", "/", i))
            i += 1
            continue
        if ch == "(":
            tokens.append(_Token("LPAREN", "(", i))
            i += 1
            continue
        if ch == ")":
            tokens.append(_Token("RPAREN", ")", i))
            i += 1
            continue
        if ch == ",":
            tokens.append(_Token("COMMA", ",", i))
            i += 1
            continue

        if ch in ('"', "'"):
            raise FormulaError(
                "INVALID_CHARACTER",
                "String literals are not allowed in formulas.",
                i,
            )

        if ch in _DISALLOWED_OPERATORS:
            raise FormulaError(
                "DISALLOWED_OPERATOR",
                f"Operator {ch!r} is not allowed in formulas.",
                i,
            )

        if ch.isdigit() or ch == ".":
            start = i
            has_dot = False
            while i < n and (expr[i].isdigit() or expr[i] == "."):
                if expr[i] == ".":
                    if has_dot:
                        raise FormulaError(
                            "INVALID_NUMBER",
                            "Invalid numeric literal with multiple decimal points.",
                            i,
                        )
                    has_dot = True
                i += 1

            # Optional scientific notation (e.g., 1e-3, 2.5E4)
            if i < n and expr[i] in ("e", "E"):
                i += 1
                if i < n and expr[i] in ("+", "-"):
                    i += 1
                exp_start = i
                while i < n and expr[i].isdigit():
                    i += 1
                if i == exp_start:
                    raise FormulaError(
                        "INVALID_NUMBER",
                        "Invalid exponent in numeric literal.",
                        start,
                    )

            raw_num = expr[start:i]
            if raw_num == ".":
                raise FormulaError("INVALID_NUMBER", "Invalid numeric literal '.'.", start)
            try:
                parsed_num = float(raw_num)
            except ValueError as exc:
                raise FormulaError(
                    "INVALID_NUMBER",
                    f"Invalid numeric literal {raw_num!r}.",
                    start,
                ) from exc
            if not math.isfinite(parsed_num):
                raise FormulaError(
                    "INVALID_NUMBER",
                    f"Numeric literal {raw_num!r} is not finite.",
                    start,
                )
            tokens.append(_Token("NUMBER", raw_num, start))
            continue

        if ch.isalpha() or ch == "_":
            start = i
            while i < n and (expr[i].isalnum() or expr[i] == "_"):
                i += 1
            tokens.append(_Token("IDENT", expr[start:i], start))
            continue

        raise FormulaError(
            "INVALID_CHARACTER",
            f"Unexpected character {ch!r} in formula.",
            i,
        )

    tokens.append(_Token("EOF", "", n))
    return tokens


# ---------------------------------------------------------------------------
# AST
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class NumberNode:
    value: float
    position: int


@dataclass(frozen=True)
class RefNode:
    ref_id: str
    position: int


@dataclass(frozen=True)
class UnaryNode:
    op: Literal["-"]
    operand: FormulaNode
    position: int


@dataclass(frozen=True)
class BinaryNode:
    op: Literal["+", "-", "*", "/"]
    left: FormulaNode
    right: FormulaNode
    position: int


@dataclass(frozen=True)
class CallNode:
    name: str
    args: tuple[FormulaNode, ...]
    position: int


FormulaNode = NumberNode | RefNode | UnaryNode | BinaryNode | CallNode


class _Parser:
    def __init__(self, tokens: list[_Token]) -> None:
        self._tokens = tokens
        self._pos = 0
        self._node_count = 0

    def _current(self) -> _Token:
        return self._tokens[self._pos]

    def _advance(self) -> _Token:
        tok = self._tokens[self._pos]
        if tok.kind != "EOF":
            self._pos += 1
        return tok

    def _count_node(self, position: int) -> None:
        self._node_count += 1
        if self._node_count > MAX_FORMULA_NODES:
            raise FormulaError(
                "MAX_NODES_EXCEEDED",
                f"Formula exceeds maximum of {MAX_FORMULA_NODES} AST nodes.",
                position,
            )

    def _check_depth(self, depth: int, position: int) -> None:
        if depth > MAX_FORMULA_DEPTH:
            raise FormulaError(
                "MAX_DEPTH_EXCEEDED",
                f"Formula exceeds maximum nesting depth of {MAX_FORMULA_DEPTH}.",
                position,
            )

    def parse(self) -> FormulaNode:
        node = self._parse_additive(depth=1)
        tok = self._current()
        if tok.kind != "EOF":
            raise FormulaError(
                "UNEXPECTED_TOKEN",
                f"Unexpected token {tok.value!r}.",
                tok.position,
            )
        return node

    def _parse_additive(self, depth: int) -> FormulaNode:
        self._check_depth(depth, self._current().position)
        node = self._parse_multiplicative(depth)
        while self._current().kind in ("PLUS", "MINUS"):
            op_tok = self._advance()
            right = self._parse_multiplicative(depth + 1)
            self._count_node(op_tok.position)
            op: Literal["+", "-"] = "+" if op_tok.kind == "PLUS" else "-"
            node = BinaryNode(op=op, left=node, right=right, position=op_tok.position)
        return node

    def _parse_multiplicative(self, depth: int) -> FormulaNode:
        self._check_depth(depth, self._current().position)
        node = self._parse_unary(depth)
        while self._current().kind in ("STAR", "SLASH"):
            op_tok = self._advance()
            right = self._parse_unary(depth + 1)
            self._count_node(op_tok.position)
            op: Literal["*", "/"] = "*" if op_tok.kind == "STAR" else "/"
            node = BinaryNode(op=op, left=node, right=right, position=op_tok.position)
        return node

    def _parse_unary(self, depth: int) -> FormulaNode:
        self._check_depth(depth, self._current().position)
        if self._current().kind == "MINUS":
            op_tok = self._advance()
            operand = self._parse_unary(depth + 1)
            self._count_node(op_tok.position)
            return UnaryNode(op="-", operand=operand, position=op_tok.position)
        if self._current().kind == "PLUS":
            tok = self._current()
            raise FormulaError(
                "DISALLOWED_OPERATOR",
                "Unary '+' operator is not allowed in formulas.",
                tok.position,
            )
        return self._parse_primary(depth)

    def _parse_primary(self, depth: int) -> FormulaNode:
        self._check_depth(depth, self._current().position)
        tok = self._current()

        if tok.kind == "NUMBER":
            self._advance()
            self._count_node(tok.position)
            return NumberNode(value=float(tok.value), position=tok.position)

        if tok.kind == "LPAREN":
            self._advance()
            inner = self._parse_additive(depth + 1)
            close = self._current()
            if close.kind != "RPAREN":
                raise FormulaError(
                    "UNEXPECTED_TOKEN",
                    "Expected closing parenthesis ')'.",
                    close.position,
                )
            self._advance()
            return inner

        if tok.kind == "IDENT":
            ident_tok = self._advance()
            if self._current().kind == "LPAREN":
                fn_name = ident_tok.value
                expected_arity = _ALLOWED_FUNCTIONS.get(fn_name)
                if expected_arity is None:
                    raise FormulaError(
                        "UNKNOWN_IDENTIFIER",
                        f"Unknown function {fn_name!r}.",
                        ident_tok.position,
                    )
                self._advance()  # consume '('
                args: list[FormulaNode] = []
                if self._current().kind != "RPAREN":
                    while True:
                        args.append(self._parse_additive(depth + 1))
                        if self._current().kind == "COMMA":
                            self._advance()
                            continue
                        break
                close = self._current()
                if close.kind != "RPAREN":
                    raise FormulaError(
                        "UNEXPECTED_TOKEN",
                        "Expected ')' after function arguments.",
                        close.position,
                    )
                self._advance()  # consume ')'
                if len(args) != expected_arity:
                    raise FormulaError(
                        "WRONG_ARITY",
                        (
                            f"Function {fn_name}() expects {expected_arity} "
                            f"argument(s), got {len(args)}."
                        ),
                        ident_tok.position,
                    )
                self._count_node(ident_tok.position)
                return CallNode(name=fn_name, args=tuple(args), position=ident_tok.position)

            if ident_tok.value in ALLOWED_QUERY_REFS:
                self._count_node(ident_tok.position)
                return RefNode(ref_id=ident_tok.value, position=ident_tok.position)

            raise FormulaError(
                "UNKNOWN_IDENTIFIER",
                (
                    f"Unknown identifier {ident_tok.value!r}. "
                    f"Allowed query references: {', '.join(ALLOWED_QUERY_REFS)}."
                ),
                ident_tok.position,
            )

        raise FormulaError(
            "UNEXPECTED_TOKEN",
            f"Unexpected token {tok.value!r}." if tok.value else "Unexpected end of formula.",
            tok.position,
        )


def parse_formula(expression: str) -> FormulaNode:
    """Parse and validate a bounded dashboard formula expression."""
    if not isinstance(expression, str):
        raise FormulaError("EMPTY_EXPRESSION", "Formula must be a string.", 0)
    if len(expression) > MAX_FORMULA_LENGTH:
        raise FormulaError(
            "EXPRESSION_TOO_LONG",
            f"Formula exceeds maximum length of {MAX_FORMULA_LENGTH} characters.",
            MAX_FORMULA_LENGTH,
        )
    if not expression.strip():
        raise FormulaError("EMPTY_EXPRESSION", "Formula cannot be empty.", 0)

    tokens = _tokenize(expression)
    return _Parser(tokens).parse()


def extract_query_refs(node: FormulaNode) -> set[str]:
    """Return all query reference identifiers (subset of `A`..`D`) used in `node`."""
    if isinstance(node, NumberNode):
        return set()
    if isinstance(node, RefNode):
        return {node.ref_id}
    if isinstance(node, UnaryNode):
        return extract_query_refs(node.operand)
    if isinstance(node, BinaryNode):
        return extract_query_refs(node.left) | extract_query_refs(node.right)
    if isinstance(node, CallNode):
        refs: set[str] = set()
        for arg in node.args:
            refs |= extract_query_refs(arg)
        return refs
    return set()


# ---------------------------------------------------------------------------
# Series alignment & safe numeric evaluation
# ---------------------------------------------------------------------------

LabelKey = tuple[tuple[str, str], ...]


@dataclass(frozen=True)
class _ScalarValue:
    value: float | None


@dataclass(frozen=True)
class _AlignedSeries:
    metric: dict[str, str]
    label_key: LabelKey
    points: dict[float, float | None]


@dataclass(frozen=True)
class _SeriesSet:
    series: list[_AlignedSeries]


_EvalValue = _ScalarValue | _SeriesSet


def _safe_float(raw: Any) -> float | None:
    if raw is None:
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) else None


def _label_key_from_metric(metric: dict[str, str]) -> LabelKey:
    return tuple(sorted((str(k), str(v)) for k, v in metric.items() if k != "__name__"))


def _coerce_series_set(raw_series: list[dict[str, Any]]) -> _SeriesSet:
    aligned: list[_AlignedSeries] = []
    for item in raw_series:
        metric_raw = item.get("metric")
        metric = {str(k): str(v) for k, v in metric_raw.items()} if isinstance(metric_raw, dict) else {}
        points: dict[float, float | None] = {}
        for pair in item.get("values") or []:
            if not isinstance(pair, (list, tuple)) or len(pair) < 2:
                continue
            ts = _safe_float(pair[0])
            if ts is None:
                continue
            points[ts] = _safe_float(pair[1])
        # Drop __name__ on derived series so label-set equality stays clean.
        clean_metric = {k: v for k, v in metric.items() if k != "__name__"}
        aligned.append(
            _AlignedSeries(
                metric=clean_metric,
                label_key=_label_key_from_metric(clean_metric),
                points=points,
            )
        )
    return _SeriesSet(series=aligned)


def _apply_unary(op: Literal["-"], val: float | None) -> float | None:
    if val is None or not math.isfinite(val):
        return None
    res = -val if op == "-" else val
    return res if math.isfinite(res) else None


def _apply_binary(op: Literal["+", "-", "*", "/"], left: float | None, right: float | None) -> float | None:
    if left is None or right is None or not math.isfinite(left) or not math.isfinite(right):
        return None
    if op == "+":
        res = left + right
    elif op == "-":
        res = left - right
    elif op == "*":
        res = left * right
    elif op == "/":
        if right == 0.0:
            return None
        res = left / right
    else:
        return None
    return res if math.isfinite(res) else None


def _apply_func(name: str, args: tuple[float | None, ...]) -> float | None:
    if any(a is None or not math.isfinite(a) for a in args):
        return None
    nums = [float(a) for a in args if a is not None]
    if name == "abs":
        res = abs(nums[0])
    elif name == "min":
        res = min(nums[0], nums[1])
    elif name == "max":
        res = max(nums[0], nums[1])
    elif name == "clamp":
        x, lo, hi = nums
        res = max(lo, min(hi, x))
    else:
        return None
    return res if math.isfinite(res) else None


def _join_series_points(
    a: dict[float, float | None],
    b: dict[float, float | None],
    op: Literal["+", "-", "*", "/"],
) -> dict[float, float | None]:
    common_ts = sorted(a.keys() & b.keys())
    return {ts: _apply_binary(op, a[ts], b[ts]) for ts in common_ts}


def _eval_binary(op: Literal["+", "-", "*", "/"], left: _EvalValue, right: _EvalValue) -> _EvalValue:
    if isinstance(left, _ScalarValue) and isinstance(right, _ScalarValue):
        return _ScalarValue(_apply_binary(op, left.value, right.value))

    if isinstance(left, _ScalarValue) and isinstance(right, _SeriesSet):
        return _SeriesSet(
            series=[
                _AlignedSeries(
                    metric=dict(s.metric),
                    label_key=s.label_key,
                    points={ts: _apply_binary(op, left.value, v) for ts, v in s.points.items()},
                )
                for s in right.series
            ]
        )

    if isinstance(left, _SeriesSet) and isinstance(right, _ScalarValue):
        return _SeriesSet(
            series=[
                _AlignedSeries(
                    metric=dict(s.metric),
                    label_key=s.label_key,
                    points={ts: _apply_binary(op, v, right.value) for ts, v in s.points.items()},
                )
                for s in left.series
            ]
        )

    assert isinstance(left, _SeriesSet) and isinstance(right, _SeriesSet)
    right_by_key = {s.label_key: s for s in right.series}
    matched: list[_AlignedSeries] = []
    for ls in left.series:
        rs = right_by_key.get(ls.label_key)
        if rs is not None:
            pts = _join_series_points(ls.points, rs.points, op)
            if pts:
                matched.append(
                    _AlignedSeries(metric=dict(ls.metric), label_key=ls.label_key, points=pts)
                )

    if matched:
        return _SeriesSet(series=matched)

    # Single-series broadcast fallback (only when label dict is empty or a matching subset).
    def _can_broadcast(small: dict[str, str], large: dict[str, str]) -> bool:
        if not small:
            return True
        return all(large.get(k) == v for k, v in small.items())

    if len(right.series) == 1 and len(left.series) >= 1:
        rs = right.series[0]
        out = []
        for ls in left.series:
            if not _can_broadcast(rs.metric, ls.metric):
                continue
            pts = _join_series_points(ls.points, rs.points, op)
            if pts:
                out.append(_AlignedSeries(metric=dict(ls.metric), label_key=ls.label_key, points=pts))
        if out:
            return _SeriesSet(series=out)

    if len(left.series) == 1 and len(right.series) >= 1:
        ls = left.series[0]
        out = []
        for rs in right.series:
            if not _can_broadcast(ls.metric, rs.metric):
                continue
            pts = _join_series_points(ls.points, rs.points, op)
            if pts:
                out.append(_AlignedSeries(metric=dict(rs.metric), label_key=rs.label_key, points=pts))
        if out:
            return _SeriesSet(series=out)

    return _SeriesSet(series=[])


def _eval_call(name: str, values: list[_EvalValue]) -> _EvalValue:
    if all(isinstance(v, _ScalarValue) for v in values):
        scalars = tuple(v.value for v in values if isinstance(v, _ScalarValue))
        return _ScalarValue(_apply_func(name, scalars))

    # Map over aligned series using left-to-right exact label-set match (or single-series broadcast).
    series_sets = [v for v in values if isinstance(v, _SeriesSet)]
    primary = max(series_sets, key=lambda ss: len(ss.series))

    out: list[_AlignedSeries] = []
    for p_series in primary.series:
        # Resolve matching series for each argument.
        matched_args: list[_ScalarValue | _AlignedSeries] = []
        skip = False
        for arg in values:
            if isinstance(arg, _ScalarValue):
                matched_args.append(arg)
                continue
            by_key = {s.label_key: s for s in arg.series}
            found = by_key.get(p_series.label_key)
            if found is None and len(arg.series) == 1:
                found = arg.series[0]
            if found is None:
                skip = True
                break
            matched_args.append(found)
        if skip:
            continue

        # Inner timestamp intersection across all series arguments.
        common_ts: set[float] = set(p_series.points.keys())
        for m in matched_args:
            if isinstance(m, _AlignedSeries):
                common_ts &= m.points.keys()
        if not common_ts:
            continue

        pts: dict[float, float | None] = {}
        for ts in sorted(common_ts):
            arg_vals = tuple(
                m.value if isinstance(m, _ScalarValue) else m.points[ts]
                for m in matched_args
            )
            pts[ts] = _apply_func(name, arg_vals)
        out.append(_AlignedSeries(metric=dict(p_series.metric), label_key=p_series.label_key, points=pts))

    return _SeriesSet(series=out)


def _eval_node(node: FormulaNode, env: dict[str, _SeriesSet]) -> _EvalValue:
    if isinstance(node, NumberNode):
        return _ScalarValue(node.value if math.isfinite(node.value) else None)
    if isinstance(node, RefNode):
        if node.ref_id not in env:
            raise FormulaError(
                "MISSING_QUERY_REF",
                f"Query reference {node.ref_id!r} is not available.",
                node.position,
            )
        return env[node.ref_id]
    if isinstance(node, UnaryNode):
        operand = _eval_node(node.operand, env)
        if isinstance(operand, _ScalarValue):
            return _ScalarValue(_apply_unary(node.op, operand.value))
        return _SeriesSet(
            series=[
                _AlignedSeries(
                    metric=dict(s.metric),
                    label_key=s.label_key,
                    points={ts: _apply_unary(node.op, v) for ts, v in s.points.items()},
                )
                for s in operand.series
            ]
        )
    if isinstance(node, BinaryNode):
        left = _eval_node(node.left, env)
        right = _eval_node(node.right, env)
        return _eval_binary(node.op, left, right)
    if isinstance(node, CallNode):
        arg_vals = [_eval_node(arg, env) for arg in node.args]
        return _eval_call(node.name, arg_vals)
    raise FormulaError("UNEXPECTED_TOKEN", "Unsupported formula AST node.", 0)


def evaluate_formula_series(
    expression: str,
    series_by_ref: dict[str, list[dict[str, Any]]],
    *,
    reference_timestamps: list[float] | None = None,
) -> list[dict[str, Any]]:
    """Parse and evaluate `expression` over `{ref_id: [{"metric": ..., "values": ...}]}`.

    Returns a list of `{"metric": dict[str, str], "values": list[[ts, str | None]]}`
    where division by zero, `NaN`, and `Infinity` are coerced to `None` (JSON `null`).
    """
    ast = parse_formula(expression)
    env = {ref_id: _coerce_series_set(items) for ref_id, items in series_by_ref.items()}
    result = _eval_node(ast, env)

    if isinstance(result, _ScalarValue):
        if reference_timestamps is None:
            return []
        val_str = None if result.value is None else str(float(result.value))
        return [
            {
                "metric": {},
                "values": [[float(ts), val_str] for ts in sorted(reference_timestamps)],
            }
        ]

    output: list[dict[str, Any]] = []
    for s in result.series:
        values = [
            [float(ts), None if v is None else str(float(v))]
            for ts, v in sorted(s.points.items())
        ]
        output.append({"metric": s.metric, "values": values})
    return output
