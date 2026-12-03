"""Real-action settlement examples, including the disputed UI screenshot hand."""
from collections import Counter
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from api import websocket as api
from game.changchun_rules import score_hand
from game.game_state import GameState
from game.room_manager import Room
from game.settlement import build_settlement
from game.tiles import build_deck, is_flower_tile


PLAYER_IDS = ['me', 'ai_player_1', 'friend', 'ai_player_3']


def all_pass(game):
    for index in list(game._pending_claims):
        if game.phase == 'claiming' and index not in game._skipped_claims:
            game.skip_claim(index)


def physical_tiles(game):
    count = Counter(game.wall) + Counter(game.treasure.revealed_tiles)
    for player in game.players:
        count.update(player.hand)
        for meld in player.melds:
            count.update(meld)
        for egg in player.eggs:
            count.update(egg['tiles'])
    for pile in game.discards:
        count.update(pile)
    return count


def make_example_game(discarder_listening=True):
    """Deal all 136 physical tiles, then reach the win through ordinary actions."""
    original = Counter(tile for tile in build_deck() if not is_flower_tile(tile))
    remaining = original.copy()
    winner_start = (['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
                    + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7', 'RED']
                    + ['EAST', 'SOUTH', 'NORTH'])
    shooter_start = (['BAMBOO_2', 'BAMBOO_3', 'BAMBOO_4' if discarder_listening else 'BAMBOO_5']
                     + ['CIRCLES_5', 'CIRCLES_6', 'CIRCLES_7']
                     + ['CHARACTERS_1'] * 3 + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9', 'GREEN'])
    draw_sequence = ['CIRCLES_9', 'WHITE', 'CIRCLES_8', 'CIRCLES_9', 'RED']
    for tiles in (winner_start, shooter_start, draw_sequence, ['CIRCLES_8']):
        remaining.subtract(tiles)
    assert min(remaining.values()) >= 0
    pool = sorted(remaining.elements())
    dealer_start = pool[:13] + ['CIRCLES_8']
    fourth_start = pool[13:26]
    wall = pool[26:]
    game = GameState('settlement-example', PLAYER_IDS, dealer_idx=0)
    game.players[1].is_ai = True
    game.players[3].is_ai = True
    game.wall = dealer_start + shooter_start + winner_start + fourth_start + draw_sequence + wall
    assert Counter(game.wall) == original
    game.deal_initial_tiles()

    game.discard_tile(0, 'CIRCLES_8')
    all_pass(game)
    game.draw_tile(1)
    game.discard_tile(1, 'CIRCLES_9')
    all_pass(game)
    game.draw_tile(2)
    game.lay_egg(2, 'wind', ['EAST', 'SOUTH', 'NORTH'])
    game.discard_tile(2, 'WHITE')
    all_pass(game)
    game.draw_tile(3)
    game.discard_tile(3, 'CIRCLES_8')
    all_pass(game)
    game.draw_tile(0)
    game.discard_tile(0, 'CIRCLES_9')
    all_pass(game)
    game.draw_tile(1)
    game.discard_tile(1, 'RED')
    assert bool(game._waits(1)) is discarder_listening
    game.declare_win(2)
    all_pass(game)
    assert game.phase == 'ended' and game.winner == 'friend'
    assert physical_tiles(game) == original
    assert sum(original.values()) == 136
    return game


class CaptureSocket:
    def __init__(self):
        self.messages = []

    async def send_json(self, message):
        self.messages.append(message)


async def settle_example(game):
    room = Room(game.room_id, '真实动作结算验收', human_players=['me', 'friend'],
                game_state=game, status='playing', round_number=1, host_id='me',
                seats=list(PLAYER_IDS), circles=2, managed=True,
                cumulative_scores={pid: 1000 for pid in PLAYER_IDS})
    sockets = {pid: CaptureSocket() for pid in PLAYER_IDS}
    manager = SimpleNamespace(get_room=lambda rid: room if rid == room.id else None,
                              get_rooms=lambda: [room])
    with patch.object(api, 'room_manager', manager), patch.object(api, '_connections', {room.id: sockets}):
        await api._handle_game_over(room.id)
        before = dict(room.cumulative_scores)
        await api._handle_game_over(room.id)
        assert before == room.cumulative_scores
    message = next(msg for msg in sockets['me'].messages if msg['type'] == 'game_over')
    state = game.to_dict(0)
    state.update(room.match_info())
    state['round_number'] = room.round_number
    state['cumulative_scores'] = dict(room.cumulative_scores)
    return room, {'state': state, 'message': message}


@pytest.mark.asyncio
@pytest.mark.parametrize('listening,expected,mode', [
    (True, [-9, -9, 23, -5], 'split'),
    (False, [-1, -21, 23, -1], 'cover'),
])
async def test_screenshot_hand_actual_dealer_egg_and_closed_hand(listening, expected, mode):
    game = make_example_game(listening)
    game.players[1].declared_ready = listening
    assert game.han_total == 4
    assert {part['name_cn']: part['multiplier'] for part in game.han_breakdown} == {'门前清': 2, '单吊': 2}
    room, fixture = await settle_example(game)
    ledger = fixture['message']['settlement']
    assert list(room.last_chip_changes.values()) == expected
    assert ledger['dealer_idx'] == 0 and ledger['pattern_multiplier'] == 4
    assert ledger['discarder_ready'] is listening and ledger['payment_mode'] == mode
    assert [row['base_share'] for row in ledger['rows']] == [2, 2, 0, 1]
    assert [row['egg_count'] for row in ledger['rows']] == [0, 0, 1, 0]
    assert [row['egg_net'] for row in ledger['rows']] == [-1, -1, 3, -1]
    assert [row['net'] for row in ledger['rows']] == expected
    assert sum(expected) == 0
    assert room.hand_results[-1]['settlement'] == ledger
    for row in ledger['rows']:
        assert row['net'] == sum(row[key] for key in ('hu_net', 'egg_net', 'kong_net', 'four_winds_net', 'other_net'))


def test_one_egg_each_offsets_but_counts_and_events_remain_visible():
    game = GameState('four-eggs', PLAYER_IDS)
    groups = [('wind', ['EAST', 'SOUTH', 'WEST']), ('dragon', ['RED', 'GREEN', 'WHITE']),
              ('one', ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']),
              ('nine', ['BAMBOO_9', 'CIRCLES_9', 'CHARACTERS_9'])]
    for index, (kind, tiles) in enumerate(groups):
        game.current_turn = index
        game.phase = 'discarding'
        game.players[index].hand = list(tiles)
        game.players[index].egg_opportunity.drawn()
        game.lay_egg(index, kind, tiles)
    game.phase = 'ended'
    ledger = build_settlement(game, game.kong_chip_transfers)
    assert [row['egg_count'] for row in ledger['rows']] == [1, 1, 1, 1]
    assert [row['egg_net'] for row in ledger['rows']] == [0, 0, 0, 0]
    assert len(ledger['events']) == 4
    assert all(sum(event['deltas'].values()) == 0 for event in ledger['events'])


def test_legacy_unknown_side_transfer_is_not_invented_as_egg_money():
    game = GameState('legacy', PLAYER_IDS)
    game.kong_chip_transfers = dict(zip(PLAYER_IDS, [3, -1, -1, -1]))
    ledger = build_settlement(game, game.kong_chip_transfers)
    assert [row['egg_net'] for row in ledger['rows']] == [0, 0, 0, 0]
    assert [row['other_net'] for row in ledger['rows']] == [3, -1, -1, -1]


def test_kong_and_four_winds_have_separate_columns():
    game = GameState('separate', PLAYER_IDS)
    game.record_kong_payment(1, 'RED', True)
    game._pay_all(0, -1, '四风连打')
    ledger = build_settlement(game, game.kong_chip_transfers)
    assert [row['kong_net'] for row in ledger['rows']] == [-4, 12, -4, -4]
    assert [row['four_winds_net'] for row in ledger['rows']] == [-3, 1, 1, 1]
    assert sum(row['net'] for row in ledger['rows']) == 0


def test_total_egg_units_include_supplements_and_weighted_kongs():
    game = GameState('egg-units', PLAYER_IDS)
    player = game.players[0]
    player.eggs = [{'kind':'wind', 'tiles':['EAST','SOUTH','WEST','NORTH']}]
    player.melds = [['BAMBOO_2']*4, ['RED']*4, ['WHITE']*4]
    player.concealed_kongs = {0, 2}
    ledger = build_settlement(game, {})
    assert ledger['rows'][0]['egg_units'] == 10  # 下蛋1+补1+普通暗2+三元明2+三元暗4
    assert [row['egg_units'] for row in ledger['rows'][1:]] == [0, 0, 0]
