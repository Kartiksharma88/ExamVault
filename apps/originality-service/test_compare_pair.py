from fastapi.testclient import TestClient
from main import app, engine, INTERNAL_SERVICE_TOKEN


def test_compare_pair_engine_and_auth():
    # Engine unit test
    base = {"stem": "A car of mass 10 kg moves at 5 m/s.", "options": ["50", "25", "10", "5"]}
    val_var = {"stem": "A car of mass 20 kg moves at 4 m/s.", "options": ["80", "20", "10", "4"]}
    drift = {"stem": "What is the capital of France?", "options": ["Paris", "London", "Rome", "Berlin"]}

    res_same = engine.compare_pair(base, base)
    assert res_same["rawSimilarity"] == 1.0
    assert res_same["maskedSimilarity"] == 1.0

    res_val = engine.compare_pair(base, val_var)
    assert 0.5 <= res_val["rawSimilarity"] < 1.0
    assert res_val["maskedSimilarity"] >= 0.80

    res_drift = engine.compare_pair(base, drift)
    assert res_drift["maskedSimilarity"] < 0.5

    # HTTP endpoint auth & response test
    client = TestClient(app)
    r_unauth = client.post("/compare-pair", json={"a": base, "b": val_var})
    assert r_unauth.status_code == 401

    r_bad = client.post(
        "/compare-pair",
        json={"a": base, "b": val_var},
        headers={"Authorization": "Bearer wrong-token"},
    )
    assert r_bad.status_code == 403

    r_ok = client.post(
        "/compare-pair",
        json={"a": base, "b": val_var},
        headers={"Authorization": f"Bearer {INTERNAL_SERVICE_TOKEN}"},
    )
    assert r_ok.status_code == 200
    data = r_ok.json()
    assert "rawSimilarity" in data
    assert "maskedSimilarity" in data
