from dataclasses import dataclass, field
from typing import Any, Optional


@dataclass
class ProductOffer:
    url: str
    store: str
    title: Optional[str] = None
    price: Optional[float] = None
    currency: str = "GEL"
    in_stock: bool = False
    brand: Optional[str] = None
    sku: Optional[str] = None
    extraction_source: str = ""  # e.g. "curl_cffi+json_ld", "playwright+dom"
    extra: dict[str, Any] = field(default_factory=dict)

    @property
    def is_complete(self) -> bool:
        """Minimum fields required to consider extraction successful."""
        return bool(self.title and self.price is not None and self.price > 0)
