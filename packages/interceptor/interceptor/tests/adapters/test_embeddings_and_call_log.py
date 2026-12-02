import pytest

from interceptor.adapters.embeddings import FallbackEmbedder, build_embedder
from interceptor.adapters.io_interceptors.llm_call_log import (
    PrefixLLMCallBlocked,
    TrackedLLMCallLog,
)
from interceptor.models.step import EMBEDDING_DIM


def test_build_embedder_offline_returns_1536_dim_unit_vector(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    emb = build_embedder()
    vec = emb.embed("hello chronosync")
    assert len(vec) == EMBEDDING_DIM
    assert emb.embed("hello chronosync") == vec


def test_fallback_embedder_uses_hash_when_primary_errors():
    class FailingPrimary:
        def embed(self, text: str) -> list[float]:
            raise RuntimeError("network disabled")

    fb = FallbackEmbedder(FailingPrimary())
    vec = fb.embed("test")
    assert fb.used_fallback is True
    assert len(vec) == EMBEDDING_DIM


def test_tracked_llm_call_log_counts_and_blocks_prefix_leaks():
    log = TrackedLLMCallLog(strict_cutoff=True)
    log.set_replay_cutoff(5)

    log.record_call(tick=1, model="gpt-4o", cached=True)
    log.record_call(tick=5, model="gpt-4o", cached=False)
    assert log.live_calls_before(5) == 0

    with pytest.raises(PrefixLLMCallBlocked):
        log.record_call(tick=3, model="gpt-4o", cached=False)
    assert log.live_calls_before(5) == 1
