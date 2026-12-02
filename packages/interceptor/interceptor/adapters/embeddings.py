from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Any

from interceptor.controllers.ports import Embedder
from interceptor.models.step import EMBEDDING_DIM
from interceptor.services.embedder import CachedEmbedder, HashEmbedder


class EmbeddingError(RuntimeError):
    """Raised when the remote embedding API fails or returns unexpected dimensions."""


class OpenAIEmbedder:
    """1536-dim embedding adapter via OpenAI Embeddings API (uses urllib)."""

    def __init__(
        self,
        api_key: str | None = None,
        model: str = "text-embedding-3-small",
        base_url: str = "https://api.openai.com/v1",
        timeout: float = 15.0,
    ) -> None:
        self._api_key = api_key or os.getenv("OPENAI_API_KEY", "")
        if not self._api_key:
            raise ValueError("OPENAI_API_KEY is required for OpenAIEmbedder")
        self._model = model
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout

    def embed(self, text: str) -> list[float]:
        payload: dict[str, Any] = {
            "input": text or " ",
            "model": self._model,
            "dimensions": EMBEDDING_DIM,
        }
        req = urllib.request.Request(
            f"{self._base_url}/embeddings",
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self._api_key}",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=self._timeout) as resp:
                body = json.loads(resp.read())
        except (urllib.error.URLError, TimeoutError, ValueError) as exc:
            raise EmbeddingError(f"OpenAI embedding request failed: {exc}") from exc

        vec = body.get("data", [{}])[0].get("embedding")
        if not isinstance(vec, list) or len(vec) != EMBEDDING_DIM:
            raise EmbeddingError(
                f"Expected {EMBEDDING_DIM}-dim embedding, got {len(vec) if isinstance(vec, list) else type(vec).__name__}"
            )
        return [float(x) for x in vec]


class FallbackEmbedder:
    """Uses primary embedder when reachable, falling back to offline HashEmbedder."""

    def __init__(self, primary: Embedder, fallback: Embedder | None = None) -> None:
        self._primary = primary
        self._fallback = fallback or HashEmbedder()
        self.used_fallback = False

    def embed(self, text: str) -> list[float]:
        try:
            self.used_fallback = False
            return self._primary.embed(text)
        except Exception:
            self.used_fallback = True
            return self._fallback.embed(text)


def build_embedder(
    api_key: str | None = None,
    model: str = "text-embedding-3-small",
    base_url: str = "https://api.openai.com/v1",
) -> Embedder:
    """Return a cached 1536-dim embedder (OpenAI with offline fallback, or HashEmbedder)."""
    key = api_key or os.getenv("OPENAI_API_KEY")
    if key:
        inner: Embedder = FallbackEmbedder(
            OpenAIEmbedder(api_key=key, model=model, base_url=base_url)
        )
    else:
        inner = HashEmbedder()
    return CachedEmbedder(inner)
