The inventory module (`inventory.mjs`, with helpers in `stock.mjs`) has bugs; make it follow this spec.

`new Inventory(initial)` takes an object mapping each SKU to its on-hand quantity, e.g. `new Inventory({ A: 10, B: 2 })`. A SKU's **on-hand** stock is what is physically there; its **available** stock is on-hand minus everything currently reserved for it by any order.

Every error is an `InventoryError` (exported from `inventory.mjs`) with a `code` and a `sku` property (`sku` is `null` for errors about orders).

- `onHand(sku)` and `available(sku)` return those numbers. An unknown SKU throws `UNKNOWN_SKU`.
- `reserve(orderId, items)` reserves stock for an order; `items` maps SKUs to quantities, e.g. `{ A: 3, B: 1 }`. With `A: 10`, reserving 3 of `A` leaves `available('A')` at 7 and `onHand('A')` at 10. If `orderId` already has an active reservation, it throws `DUPLICATE_ORDER`. Otherwise the lines are checked in object order and the first problem throws: an unknown SKU (`UNKNOWN_SKU`), a quantity that is not a positive integer such as `0`, `-1`, `1.5` or `'2'` (`INVALID_QUANTITY`), or a quantity greater than the available stock (`INSUFFICIENT_STOCK`; reserving exactly the available quantity is fine). A reserve is all-or-nothing: when it throws, nothing from that call is reserved and the order id remains unused.
- `release(orderId)` cancels the order's active reservation, making its quantities available again, and returns `true`. If the order has no active reservation (never reserved, already released, or committed) it returns `false` and changes nothing, so releasing twice is safe.
- `commit(orderId)` ships the order: on-hand stock goes down by the reserved quantities, available stock stays the same, and the reservation ends. If the order has no active reservation it throws `UNKNOWN_ORDER`.
- `restock(sku, qty)` adds `qty` to the on-hand stock, creating the SKU if it is unknown. `qty` must be a positive integer, otherwise it throws `INVALID_QUANTITY`.

An order id whose reservation was released or committed may be used again for a new reservation.

`node test.mjs` has tests for part of this.

What I want: the whole specification above implemented and working, not only the parts the tests check.
