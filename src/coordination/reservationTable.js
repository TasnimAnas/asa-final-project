// Shared reservation table. It prevents both agents from committing to the
// same parcel/tile/mission and automatically removes stale reservations.
export class ReservationTable {
  constructor({ defaultTtlMs = 8000 } = {}) {
    this.defaultTtlMs = defaultTtlMs;
    this.reservations = new Map();
  }

  reserve({ resourceType, resourceId, reservedBy, reason = "", ttlMs = this.defaultTtlMs }) {
    const key = reservationKey(resourceType, resourceId);
    this.reservations.set(key, {
      resourceType,
      resourceId,
      reservedBy,
      expiresAt: Date.now() + ttlMs,
      reason,
    });
    return this.reservations.get(key);
  }

  release(resourceType, resourceId, reservedBy = undefined) {
    const key = reservationKey(resourceType, resourceId);
    const current = this.reservations.get(key);
    if (!current) return false;
    if (reservedBy && current.reservedBy !== reservedBy) return false;
    return this.reservations.delete(key);
  }

  get(resourceType, resourceId) {
    this.pruneExpired();
    return this.reservations.get(reservationKey(resourceType, resourceId));
  }

  isReservedByOther(resourceType, resourceId, agentName) {
    const reservation = this.get(resourceType, resourceId);
    return Boolean(reservation && reservation.reservedBy !== agentName);
  }

  pruneExpired(now = Date.now()) {
    for (const [key, reservation] of this.reservations) {
      if (reservation.expiresAt <= now) this.reservations.delete(key);
    }
  }

  toJSON() {
    this.pruneExpired();
    return [...this.reservations.values()];
  }
}

export const reservationKey = (resourceType, resourceId) => {
  return `${resourceType}:${resourceId}`;
};
