"""Changchun win payments, separate from hand-pattern multipliers."""


BAO_WIN_TYPES = frozenset({'通宝胡', '摸宝胡'})


def payment_base(winner, dealer, payer, discarder=None, win_type=None):
    """One payer's base share; bao multipliers already include self-draw."""
    if payer == winner:
        return 0
    base = 2 if dealer in (winner, payer) else 1
    if discarder is None:
        if win_type not in BAO_WIN_TYPES:
            base *= 2
    elif payer == discarder:
        base *= 2
    return base


def win_payments(winner, dealer, multiplier, discarder=None, discarder_ready=None, *, win_type=None, player_count=4):
    """Return one zero-sum delta per seat; discard wins require readiness."""
    if type(player_count) is not int or player_count not in (3, 4):
        raise ValueError("Mahjong requires three or four seats")
    if (type(winner) is not int or type(dealer) is not int
            or winner not in range(player_count) or dealer not in range(player_count)):
        raise ValueError("Invalid seat")
    if multiplier < 1:
        raise ValueError("Multiplier must be positive")
    if discarder is not None:
        if type(discarder) is not int or discarder not in range(player_count) or discarder == winner:
            raise ValueError("Invalid discarder")
        if not isinstance(discarder_ready, bool):
            raise ValueError("Discarder's ready status is required")
    payments = [0] * player_count
    for payer in range(player_count):
        if payer == winner:
            continue
        base = payment_base(winner, dealer, payer, discarder, win_type)
        payments[payer] = base * multiplier
    if discarder is not None and not discarder_ready:
        total = sum(payments)
        payments = [0] * player_count
        payments[discarder] = total
    deltas = [-payment for payment in payments]
    deltas[winner] = sum(payments)
    return deltas

def wall_finished(wall, revealed_tiles=()):
    """Count current and previous treasure indicators as part of the wall."""
    return len(wall) + len(revealed_tiles) <= 12


class Treasure:
    """Shared treasure selected from the current end of the wall.

    Each reveal removes the current last tile permanently. Previous indicators
    remain in revealed_tiles for tile accounting; only tile is the active treasure.
    """

    def __init__(self):
        self.tile = None
        self.revealed_tiles = []

    def reveal(self, wall):
        if not wall:
            raise ValueError("Cannot reveal treasure from an empty wall")
        self.tile = wall.pop()
        self.revealed_tiles.append(self.tile)
        return self.tile

    def needs_reroll(self, discards, melds):
        """Count exposed physical copies, excluding the reserved indicator."""
        if self.tile is None:
            return False
        visible = sum(pile.count(self.tile) for pile in discards)
        visible += sum(meld.count(self.tile) for meld in melds)
        return visible == 3

    def declaration_multiplier(self, waiting_tiles):
        return 8 if self.tile is not None and self.tile in waiting_tiles else 1

    def draw_multiplier(self, drawn_tile, declared_ready):
        return 4 if declared_ready and self.tile is not None and drawn_tile == self.tile else 1

    def view_for(self, declared_ready):
        """Return only treasure information visible to this recipient."""
        return {
            "expired_tiles": list(self.revealed_tiles[:-1]),
            "active_tile": self.tile if declared_ready else None,
            "indicator_count": len(self.revealed_tiles),
        }

    def turn_multiplier(self, waiting_tiles, declared_ready, player_idx, current_turn):
        """Tong-bao is evaluated only on the ready player's own turn."""
        if not declared_ready or player_idx != current_turn:
            return 1
        return self.declaration_multiplier(waiting_tiles)

    def refresh_if_exhausted(self, wall, discards, melds):
        """Replace exhausted treasure, including exhausted replacement tiles."""
        while wall and self.needs_reroll(discards, melds) and not wall_finished(wall, self.revealed_tiles):
            self.reveal(wall)

class FirstEggOpportunity:
    """Track a player's first egg window, independent of table-round number.

    Call skipped_by_pung for players bypassed by a resolved pung, drawn after
    their ordinary turn draw, and finish on their first discard or window skip.
    Kong replacement draws must not call drawn.
    """

    def __init__(self):
        self.skipped = False
        self.has_drawn = False
        self.first_claim = False
        self.closed = False

    def claimed_first_meld(self):
        if not self.closed:
            self.first_claim = True

    def skipped_by_pung(self):
        if not self.closed and not self.has_drawn:
            self.skipped = True

    def can_lay(self, phase, own_turn):
        if self.closed or not own_turn:
            return False
        if self.first_claim:
            return phase == 'discarding'
        if self.skipped:
            return phase == 'drawing' and not self.has_drawn
        return phase == 'discarding' and self.has_drawn

    def drawn(self):
        self.has_drawn = True
        if self.skipped:
            self.closed = True

    def finish(self):
        self.closed = True
