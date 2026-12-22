# PromQL Compiler (`api/app/promql`)

## Overview

Pure-Python PromQL lexer, recursive-descent parser with identifier and ReDoS guards, and parameterized ClickHouse SQL compiler enforcing tenant isolation on every generated query.

## Interface

- [__init__.py:27](./__init__.py#L27): Re-exports all public symbols from `lexer.py`, `parser.py`, and `compiler.py`.
- **Lexer** ([lexer.py](./lexer.py)):
  - `PromQLError(ValueError)`
  - `TokenType` (`StrEnum`): `IDENT`, `STRING`, `DURATION`, `NUMBER`, `LBRACE`, `RBRACE`, `LPAREN`, `RPAREN`, `LBRACKET`, `RBRACKET`, `COMMA`, `EQ`, `NEQ`, `RE_EQ`, `RE_NEQ`, `EOF`.
  - `Token(kind, value, pos)` (frozen dataclass).
  - `tokenize(text: str) -> list[Token]`: Supports escape sequences (`\n`, `\t`, `\r`, `\\`, `\"`, `\'`), simple/compound durations (`s,m,h,d,w,y`), numbers, and identifiers.
- **Parser & validators** ([parser.py](./parser.py)):
  - AST nodes (frozen dataclasses): `LabelMatcher(name, op, value)`, `VectorSelector(metric_name, matchers=())`, `MatrixSelector(selector, range_seconds)`, `CallExpr(func, arg)` (`rate|avg_over_time`), `AggrExpr(op, grouping, expr, quantile=None)` (`sum|avg|min|max|quantile`), `PromQLExpr` union.
  - Functions: `validate_identifier(name, kind="identifier")`, `validate_regex(pattern)`, `parse_duration_seconds(raw) -> int`, `parse_promql(query) -> PromQLExpr`, `parse_matchers(match_expr) -> VectorSelector`.
- **ClickHouse SQL compiler** ([compiler.py](./compiler.py)):
  - `CompiledQuery(sql, params, table, is_aggregated=False, by_labels=())` (frozen dataclass).
  - `select_rollup_table(step_seconds, *, force_raw=False) -> str`: Maps `<60s` (or `force_raw`) to `metrics_samples`, `<300s` to `metrics_1m`, `<3600s` to `metrics_5m`, else `metrics_1h`.
  - `compile_query_range(expr, tenant_id, start, end, step_seconds) -> CompiledQuery`
  - `compile_query(expr, tenant_id, eval_time) -> CompiledQuery`
  - `compile_series_query(selectors, tenant_id) -> CompiledQuery`
  - `compile_labels_query(selectors, tenant_id) -> CompiledQuery`
  - `compile_label_values_query(label_name, selectors, tenant_id) -> CompiledQuery`

## Invariants

- **Strict tenant isolation**: `tenant_id` is forbidden in label matchers ([parser.py:365-366](./parser.py#L365-L366), [compiler.py:87-88](./compiler.py#L87-L88)), `by (...)` grouping clauses ([parser.py:267-268](./parser.py#L267-L268), [compiler.py:130-131](./compiler.py#L130-L131)), and label-values queries ([compiler.py:422-423](./compiler.py#L422-L423)). Every compiled query binds `tenant_id = %(tenant_id)s`.
- **Parameterized SQL only**: All user-supplied values, metric names, label keys, regexes, timestamps, and quantile parameters are emitted as ClickHouse `%(name)s` bind parameters.
- **Identifier & ReDoS guards**: Identifiers must match `^[a-zA-Z_][a-zA-Z0-9_.:-]*$` and be `<= 256` chars ([parser.py:12-13](./parser.py#L12-L13)). Regexes must be `<= 256` chars, free of backreferences (`\[1-9]`, `(?P=`), free of nested/stacked quantifiers, and valid Python `re.compile` syntax ([parser.py:37-149](./parser.py#L37-L149)).
- **Bounded quantile & duration**: `quantile()` requires a finite float strictly in `(0.0, 1.0)` ([parser.py:302-305](./parser.py#L302-L305), [compiler.py:34-39](./compiler.py#L34-L39)). `parse_duration_seconds` requires `> 0` and `compile_query_range` requires `step_seconds > 0` ([compiler.py:172-173](./compiler.py#L172-L173)).
- **Rate counter semantics**: `rate()` forces `metrics_samples` and clamps output via `greatest(0.0, ...)` ([compiler.py:177](./compiler.py#L177), [compiler.py:199-203](./compiler.py#L199-L203)). Instant queries without a range vector default to `_DEFAULT_INSTANT_LOOKBACK_S = 300` ([compiler.py:22](./compiler.py#L22), [compiler.py:282](./compiler.py#L282)).
- **No wildcard `tenant_id` bypass**: `__name__` maps to `m.metric_name`, `host_id` maps to `m.host_id`, all other labels index `m.labels[%(key)s]`.

## Side Effects

- None. Pure CPU-bound tokenization, parsing, validation, and SQL/parameter generation with no I/O or global mutable state.

## Verification

- `python -m pytest api/tests -q` (with `PYTHONPATH=.;api`)
