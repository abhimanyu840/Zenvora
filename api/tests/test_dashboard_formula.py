"""Unit and security/fuzz-style tests for bounded dashboard formula engine (HR-D6)."""

from __future__ import annotations

import math

import pytest

from app.dashboard_formula import (
    ALLOWED_QUERY_REFS,
    MAX_FORMULA_DEPTH,
    MAX_FORMULA_LENGTH,
    MAX_FORMULA_NODES,
    FormulaError,
    evaluate_formula_series,
    extract_query_refs,
    parse_formula,
)


def _series(metric: dict[str, str], points: list[tuple[float, float | str | None]]) -> dict:
    return {"metric": metric, "values": [[ts, val] for ts, val in points]}


def test_allowed_refs_match_query_limit() -> None:
    assert ALLOWED_QUERY_REFS == ("A", "B", "C", "D")


def test_valid_arithmetic_and_functions() -> None:
    env = {
        "A": [_series({"host_id": "web-01"}, [(100.0, 20.0), (160.0, 80.0)])],
        "B": [_series({"host_id": "web-01"}, [(100.0, 40.0), (160.0, 50.0)])],
    }

    res_inv = evaluate_formula_series("100 - A", env)
    assert res_inv == [
        {"metric": {"host_id": "web-01"}, "values": [[100.0, "80.0"], [160.0, "20.0"]]}
    ]

    res_div = evaluate_formula_series("A / B", env)
    assert res_div == [
        {"metric": {"host_id": "web-01"}, "values": [[100.0, "0.5"], [160.0, "1.6"]]}
    ]

    res_clamp = evaluate_formula_series("clamp(A + B, 0, 100)", env)
    assert res_clamp == [
        {"metric": {"host_id": "web-01"}, "values": [[100.0, "60.0"], [160.0, "100.0"]]}
    ]

    res_funcs = evaluate_formula_series("max(abs(-A), min(B, 30))", env)
    assert res_funcs == [
        {"metric": {"host_id": "web-01"}, "values": [[100.0, "30.0"], [160.0, "80.0"]]}
    ]


def test_extract_query_refs() -> None:
    ast = parse_formula("clamp((A + B) / C - D, 0, 100)")
    assert extract_query_refs(ast) == {"A", "B", "C", "D"}
    assert extract_query_refs(parse_formula("42 + 1")) == set()


def test_inner_timestamp_alignment_and_exact_label_match() -> None:
    env = {
        "A": [
            _series({"host_id": "web-01", "env": "prod"}, [(10.0, 10.0), (20.0, 20.0)]),
            _series({"host_id": "web-02", "env": "prod"}, [(10.0, 30.0), (20.0, 40.0)]),
        ],
        "B": [
            _series({"host_id": "web-01", "env": "prod"}, [(20.0, 5.0), (30.0, 9.0)]),
            _series({"host_id": "web-03", "env": "prod"}, [(10.0, 1.0), (20.0, 2.0)]),
        ],
    }
    res = evaluate_formula_series("A + B", env)
    # Only host_id=web-01 matches exactly on labels, and only ts=20.0 is in both.
    assert res == [
        {"metric": {"env": "prod", "host_id": "web-01"}, "values": [[20.0, "25.0"]]}
    ]


def test_single_series_scalar_broadcast() -> None:
    env = {
        "A": [
            _series({"host_id": "web-01"}, [(10.0, 50.0), (20.0, 100.0)]),
            _series({"host_id": "web-02"}, [(10.0, 25.0), (20.0, 50.0)]),
        ],
        "B": [
            _series({}, [(10.0, 100.0), (20.0, 200.0)]),
        ],
    }
    res = evaluate_formula_series("A / B", env)
    assert len(res) == 2
    by_host = {s["metric"]["host_id"]: s["values"] for s in res}
    assert by_host["web-01"] == [[10.0, "0.5"], [20.0, "0.5"]]
    assert by_host["web-02"] == [[10.0, "0.25"], [20.0, "0.25"]]


def test_single_series_disjoint_labels_do_not_broadcast() -> None:
    env = {
        "A": [_series({"host_id": "web-1"}, [(10.0, 50.0)])],
        "B": [_series({"host_id": "web-2"}, [(10.0, 100.0)])],
    }
    assert evaluate_formula_series("A / B", env) == []

    env_disjoint = {
        "A": [_series({"host_id": "web-1"}, [(10.0, 50.0)])],
        "B": [_series({"role": "total"}, [(10.0, 100.0)])],
    }
    assert evaluate_formula_series("A / B", env_disjoint) == []


def test_div_by_zero_nan_and_infinity_coerce_to_none() -> None:
    env = {
        "A": [
            _series(
                {"host_id": "web-01"},
                [
                    (10.0, 10.0),
                    (20.0, math.nan),
                    (30.0, math.inf),
                    (40.0, "NaN"),
                    (50.0, "Infinity"),
                ],
            )
        ],
        "B": [
            _series(
                {"host_id": "web-01"},
                [
                    (10.0, 0.0),
                    (20.0, 2.0),
                    (30.0, 2.0),
                    (40.0, 1.0),
                    (50.0, 1.0),
                ],
            )
        ],
    }
    res = evaluate_formula_series("A / B", env)
    assert res == [
        {
            "metric": {"host_id": "web-01"},
            "values": [
                [10.0, None],
                [20.0, None],
                [30.0, None],
                [40.0, None],
                [50.0, None],
            ],
        }
    ]


def test_pure_scalar_formula_with_and_without_reference_timestamps() -> None:
    assert evaluate_formula_series("10 + 5", {}) == []
    assert evaluate_formula_series("10 + 5", {}, reference_timestamps=[100.0, 200.0]) == [
        {"metric": {}, "values": [[100.0, "15.0"], [200.0, "15.0"]]}
    ]


def test_hard_bounds_length_depth_and_nodes() -> None:
    # Oversized expression (> 256 chars)
    too_long = "A" + (" + A" * 100)
    assert len(too_long) > MAX_FORMULA_LENGTH
    with pytest.raises(FormulaError) as exc_len:
        parse_formula(too_long)
    assert exc_len.value.code == "EXPRESSION_TOO_LONG"

    # Too deeply nested (> 12)
    too_deep = ("(" * (MAX_FORMULA_DEPTH + 1)) + "A" + (")" * (MAX_FORMULA_DEPTH + 1))
    with pytest.raises(FormulaError) as exc_depth:
        parse_formula(too_deep)
    assert exc_depth.value.code == "MAX_DEPTH_EXCEEDED"

    # Too many AST nodes (> 64)
    too_many_nodes = "+".join(["1"] * 35)  # 35 literals + 34 binary ops = 69 nodes
    assert len(too_many_nodes) <= MAX_FORMULA_LENGTH
    with pytest.raises(FormulaError) as exc_nodes:
        parse_formula(too_many_nodes)
    assert exc_nodes.value.code == "MAX_NODES_EXCEEDED"
    assert MAX_FORMULA_NODES == 64


@pytest.mark.parametrize(
    "payload",
    [
        "",
        "   ",
        "E",
        "A + E",
        "__import__('os').system('id')",
        "open('/etc/passwd')",
        "eval('1+1')",
        "exec('x=1')",
        "A = 1",
        "A ** 2",
        "A // 2",
        "A % 2",
        "A == B",
        "A and B",
        "+A",
        "abs()",
        "abs(A, B)",
        "min(A)",
        "clamp(A, 0)",
        "1..2",
        "1e",
        "(A + B",
        "A + B)",
        "A; B",
        "'hello'",
        '"hello"',
        "for x in A: x",
    ],
)
def test_rejects_invalid_and_injection_payloads(payload: str) -> None:
    with pytest.raises(FormulaError) as exc_info:
        parse_formula(payload)
    d = exc_info.value.to_dict()
    assert isinstance(d["code"], str) and d["code"]
    assert isinstance(d["message"], str) and d["message"]
    assert isinstance(d["position"], int) and d["position"] >= 0
