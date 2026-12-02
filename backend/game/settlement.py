"""Auditable descriptions of transfers already calculated by the game engine."""

from collections import defaultdict
from .tiles import DRAGON_TILES
from .changchun import BAO_WIN_TYPES, payment_base


EVENT_COLUMNS = {
    '下蛋': 'egg_net',
    '补蛋': 'egg_net',
    '明杠': 'kong_net',
    '暗杠': 'kong_net',
    '四风连打': 'four_winds_net',
}


def build_settlement(game, net_changes, discarder_ready=None):
    """Describe actual net transfers without applying or recalculating payments.

    Unknown legacy side transfers remain visible in other_net. They are never
    labelled as egg or kong money without a corresponding completed event.
    """
    winner_idx = next((i for i, player in enumerate(game.players)
                       if player.id == game.winner), None)
    discarder_idx = game.win_discarder_idx if game.win_ron else None
    if winner_idx is None:
        mode = 'draw'
    elif discarder_idx is None:
        mode = 'self_draw'
    else:
        mode = 'split' if discarder_ready else 'cover'

    events = []
    columns = defaultdict(lambda: defaultdict(int))
    for event in game.payment_events:
        actor = event['player_idx']
        amount = event['per_player']
        column = EVENT_COLUMNS.get(event['reason'])
        if column is None:
            continue
        event_deltas = {}
        for index, player in enumerate(game.players):
            delta = amount * (len(game.players) - 1) if index == actor else -amount
            columns[player.id][column] += delta
            event_deltas[player.id] = delta
        events.append({**event, 'deltas': event_deltas})

    rows = []
    for index, player in enumerate(game.players):
        side_total = game.kong_chip_transfers.get(player.id, 0)
        known = columns[player.id]
        known_total = sum(known.values())
        is_payer = winner_idx is not None and index != winner_idx
        dealer_factor = 2 if game.dealer_idx in (index, winner_idx) else 1
        base_share = payment_base(winner_idx, game.dealer_idx, index, discarder_idx, game.win_type) if is_payer else 0
        outcome_factor = base_share // dealer_factor if is_payer else 1
        rows.append({
            'player_id': player.id,
            'seat_index': index,
            'is_dealer': index == game.dealer_idx,
            'base_share': base_share,
            'dealer_factor': dealer_factor if is_payer else 1,
            'outcome_factor': outcome_factor if is_payer else 1,
            'hu_net': net_changes.get(player.id, 0) - side_total,
            'egg_net': known.get('egg_net', 0),
            'kong_net': known.get('kong_net', 0),
            'four_winds_net': known.get('four_winds_net', 0),
            'other_net': side_total - known_total,
            'net': net_changes.get(player.id, 0),
            'egg_units': len(player.eggs)
                + sum(max(0, len(egg['tiles']) - 3) for egg in player.eggs)
                + sum((2 if meld_index in player.concealed_kongs else 1)
                      * (2 if meld[0] in DRAGON_TILES else 1)
                      for meld_index, meld in enumerate(player.melds) if len(meld) == 4),
            'egg_count': len(player.eggs),
            'egg_supplements': sum(max(0, len(egg['tiles']) - 3) for egg in player.eggs),
            'kong_count': sum(len(meld) == 4 for meld in player.melds),
        })
    return {
        'player_count': len(game.players),
        'dealer_idx': game.dealer_idx,
        'winner_idx': winner_idx,
        'discarder_idx': discarder_idx,
        'discarder_ready': discarder_ready if discarder_idx is not None else None,
        'pattern_multiplier': game.han_total if winner_idx is not None else 0,
        'payment_mode': mode,
        'win_type': game.win_type,
        'self_draw_included': mode == 'self_draw' and game.win_type in BAO_WIN_TYPES,
        'total_base': sum(row['base_share'] for row in rows),
        'rows': rows,
        'events': events,
    }
