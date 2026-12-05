from dataclasses import dataclass, field
from typing import Any, Optional


@dataclass
class ProductOffer:
    url: str
    website: str
    raw_title: Optional[str] = None
    name: Optional[str] = None
    price: Optional[float] = None
    currency: str = "GEL"
    in_stock: bool = False
    brand: Optional[str] = None
    extraction_source: str = ""
    extra: dict[str, Any] = field(default_factory=dict)

    @property
    def is_complete(self) -> bool:
        """Minimum fields required to store the product."""
        return bool(self.name and self.price is not None and self.price > 0)


@dataclass
class UpsertResult:
    id: int
    name: str
    price: float
    website: str
    date_gathered: str
    action: str  # "inserted" | "updated"
