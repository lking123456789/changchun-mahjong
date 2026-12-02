"""Private declaration-time wait kinds stay visible throughout a ready hand."""
from collections import Counter
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from api import websocket as api
from game.game_state import GameState


WAIT = (['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
        + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7']
        + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9', 'RED'])


def game(hand=None, melds=(), eggs=(), draw='CIRCLES_8', indicator='GREEN', replacement='CHARACTERS_8'):
    gs = GameState('listening-view', list('abcd'))
    owner = gs.players[0]
    owner.hand = list(WAIT if hand is None else hand)
    owner.melds = deepcopy(list(melds))
    owner.eggs = deepcopy(list(eggs))
    for tile in owner.hand + [tile for meld in owner.melds for tile in meld] + [tile for egg in owner.eggs for tile in egg['tiles']]:
        gs.wall.remove(tile)
    for tile in (draw, indicator, replacement):
        gs.wall.remove(tile)
    for player in gs.players:
        player.egg_opportunity.finish()
    for player in gs.players[1:]:
        player.hand = [gs.wall.pop(0) for _ in range(13)]
    gs.wall.insert(0, draw)
    gs.wall.extend([replacement, indicator])
    return gs


def physical(gs):
    tiles = Counter(gs.wall + gs.treasure.revealed_tiles)
    for player in gs.players:
        tiles.update(player.hand)
        for meld in player.melds:
            tiles.update(meld)
        for egg in player.eggs:
            tiles.update(egg['tiles'])
    for pile in gs.discards:
        tiles.update(pile)
    if gs._pending_extension:
        tiles.update([gs._pending_extension['tile']])
    return tiles


def pass_all(gs):
    for idx in list(gs._pending_claims - gs._skipped_claims):
        if gs.phase == 'claiming':
            gs.skip_claim(idx)


def test_declaration_saves_private_immutable_waits_without_changing_hand():
    gs = game()
    original = list(gs.players[0].hand)
    assert gs.to_dict(0)['listening_waits'] == []
    assert gs.to_dict(0)['ready_waits'] == ['RED']
    gs.declare_ready(0)
    assert gs.players[0].hand == original
    assert gs.players[0].declared_waits == ('RED',)
    view = gs.to_dict(0)
    assert view['listening_waits'] == ['RED'] and view['ready_waits'] == []
    view['listening_waits'].append('WHITE')
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    for viewer in (1, 2, 3, None):
        other = gs.to_dict(viewer)
        assert other['listening_waits'] == []
        assert all('declared_waits' not in player and 'listening_waits' not in player for player in other['players'])


def test_locked_waits_survive_draw_discard_and_other_turns():
    gs = game()
    original = physical(gs)
    gs.declare_ready(0)
    drawn = gs.draw_tile(0)
    assert len(gs.players[0].hand) == 14
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    gs.discard_tile(0, drawn)
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    pass_all(gs)
    assert gs.current_turn == 1 and gs.phase == 'drawing'
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    assert physical(gs) == original


@pytest.mark.parametrize('indicator,draw,kind', [('RED', 'CIRCLES_8', '通宝胡'), ('GREEN', 'GREEN', '摸宝胡')])
def test_bao_pending_and_ended_keep_original_waits_not_actual_bao(indicator, draw, kind):
    gs = game(draw=draw, indicator=indicator)
    original = physical(gs)
    gs.declare_ready(0)
    if kind == '摸宝胡':
        gs.draw_tile(0)
    assert gs.phase == 'winning'
    assert gs.pending_bao_win['win_type'] == kind
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    assert all(gs.to_dict(viewer)['listening_waits'] == [] for viewer in (1, 2, 3, None))
    gs.declare_win(0)
    assert gs.phase == 'ended' and gs.to_dict(0)['listening_waits'] == ['RED']
    assert all(gs.to_dict(viewer)['listening_waits'] == [] for viewer in (1, 2, 3, None))
    assert physical(gs) == original


@pytest.mark.parametrize('added', [False, True])
def test_preserving_kongs_keep_the_declaration_snapshot(added):
    gs = game(hand=WAIT[3:] if added else WAIT, melds=[['BAMBOO_1'] * 3] if added else (), draw='BAMBOO_1')
    original = physical(gs)
    gs.declare_ready(0)
    gs.draw_tile(0)
    assert 'BAMBOO_1' in gs.kong_options(0)
    gs.claim_kong(0, 'BAMBOO_1')
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    pass_all(gs)
    assert gs.phase == 'discarding'
    assert gs.players[0].melds == [['BAMBOO_1'] * 4]
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    assert physical(gs) == original


def test_supplement_exhausted_wait_remains_visible_with_zero_remaining():
    hand = ['CIRCLES_1'] * 2 + ['BAMBOO_2', 'BAMBOO_3', 'BAMBOO_4',
                                'CHARACTERS_4', 'CHARACTERS_5', 'CHARACTERS_6', 'RED', 'RED']
    eggs = [{'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']}]
    gs = game(hand=hand, eggs=eggs, draw='CIRCLES_1')
    original = physical(gs)
    gs.declare_ready(0)
    announced = gs.listening_waits(0)
    assert set(announced) == {'CIRCLES_1', 'RED'}
    gs.draw_tile(0)
    gs.supplement_egg(0, 0, 'CIRCLES_1')
    pass_all(gs)
    assert gs.phase == 'discarding'
    assert gs.to_dict(0)['listening_waits'] == announced
    assert gs.to_dict(0)['possible_remaining_counts']['CIRCLES_1'] == 0
    before_draw = list(gs.players[0].hand)
    before_draw.remove(gs.last_drawn_tile)
    assert 'CIRCLES_1' not in gs._waits(0, before_draw)
    assert physical(gs) == original


def test_old_direct_ready_flag_uses_base_hand_or_identifiable_draw_without_mutation():
    gs = game()
    gs.players[0].declared_ready = True
    assert gs.players[0].declared_waits is None
    assert gs.listening_waits(0) == ['RED']
    gs.draw_tile(0)
    original = deepcopy(gs.players[0].hand)
    assert gs.listening_waits(0) == ['RED']
    assert gs.players[0].hand == original and gs.players[0].declared_waits is None
    gs.current_turn = 1
    assert gs.listening_waits(0) == []  # No reliable legacy draw identity.


def test_fresh_game_starts_without_declaration_waits_and_proxy_does_not_hide_own_information():
    gs = game()
    gs.declare_ready(0)
    gs.players[0].auto_play = True
    assert gs.to_dict(0)['listening_waits'] == ['RED']
    fresh = GameState('next-hand', list('abcd'))
    assert fresh.to_dict(0)['listening_waits'] == []
    assert all(player.declared_waits is None for player in fresh.players)


@pytest.mark.asyncio
async def test_action_required_supplies_only_owners_frozen_waits(monkeypatch):
    gs = game(draw='GREEN', indicator='GREEN')
    gs.declare_ready(0)
    gs.draw_tile(0)
    sockets = {pid: SimpleNamespace(send_json=AsyncMock()) for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _: SimpleNamespace(game_state=gs)))
    monkeypatch.setattr(api, '_connections', {gs.room_id: sockets})
    await api._send_action_required(gs.room_id, 0)
    payload = sockets['a'].send_json.await_args.args[0]
    assert payload['listening_waits'] == ['RED']
    assert payload['pending_bao_win']['winning_tile'] == 'GREEN'
    for pid in 'bcd':
        sockets[pid].send_json.assert_not_awaited()
