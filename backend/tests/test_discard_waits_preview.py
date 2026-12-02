"""Recipient-only discard previews and counts of still-unknown tile copies."""
from collections import Counter
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from api import websocket as api
from game import game_state as game_module
from game.game_state import GameState
from game.changchun_rules import PLAYABLE_TILES


LUXURY_WAIT = (['BAMBOO_8'] * 2 + ['BAMBOO_9'] * 2 + ['CIRCLES_3'] * 2
               + ['CIRCLES_5'] * 2 + ['CIRCLES_9'] * 3 + ['CHARACTERS_3'] * 2)


def table():
    gs = GameState('discard-preview', list('abcd'))
    gs.players[0].hand = LUXURY_WAIT + ['GREEN']
    for tile in gs.players[0].hand:
        gs.wall.remove(tile)
    gs.phase = 'discarding'
    gs.current_turn = 0
    gs.last_drawn_tile = 'GREEN'
    return gs


def test_luxury_discard_waits_are_legal_and_do_not_mutate_or_announce_ready():
    gs = table()
    hand, wall = list(gs.players[0].hand), list(gs.wall)
    state = gs.to_dict(0)
    assert state['discard_waits']['GREEN'] == ['CIRCLES_9']
    assert state['discard_waits']['CIRCLES_9'] == ['GREEN']
    assert state['possible_remaining_counts']['CIRCLES_9'] == 1
    assert state['possible_remaining_counts']['GREEN'] == 3
    assert gs.players[0].hand == hand and gs.wall == wall
    assert not gs.players[0].declared_ready and gs.phase == 'discarding'
    assert not any(gs.discards)


def test_hypothetical_discard_of_a_waiting_kind_is_not_subtracted_twice():
    gs = table()
    # This hand is already complete. Discarding a red still waits for red.
    gs.players[0].hand = (['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
        + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7']
        + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9'] + ['RED'] * 2)
    gs.discards[1] = ['RED']
    preview = gs.discard_waits(0)
    assert 'RED' in preview['RED']
    assert gs.possible_remaining_counts(0)['RED'] == 1  # 4 - hand 2 - public 1
    after = list(gs.players[0].hand)
    after.remove('RED')
    assert 4 - after.count('RED') - (gs.discards[1].count('RED') + 1) == 1


def test_zero_remaining_stays_in_legal_wait_preview():
    gs = table()
    gs.wall.remove('CIRCLES_9')
    gs.discards[1] = ['CIRCLES_9']
    assert gs.discard_waits(0)['GREEN'] == ['CIRCLES_9']
    assert gs.possible_remaining_counts(0)['CIRCLES_9'] == 0


@pytest.mark.parametrize('phase', ['drawing', 'claiming', 'winning', 'ended', 'waiting'])
def test_non_discard_phases_never_offer_hypothetical_discards(phase):
    gs = table()
    gs.phase = phase
    assert gs.discard_waits(0) == {}


def test_authority_final_round_autoplay_and_ready_lock():
    gs = table()
    for viewer in (1, 2, 3, None):
        assert gs.to_dict(viewer)['discard_waits'] == {}
    assert gs.to_dict(None)['possible_remaining_counts'] == {}
    gs.final_round = True
    assert gs.discard_waits(0) == {}
    gs.final_round = False
    gs.players[0].auto_play = True
    assert gs.discard_waits(0) == {}
    gs.players[0].auto_play = False
    gs.players[0].declared_ready = True
    assert gs.discard_waits(0) == {'GREEN': ['CIRCLES_9']}
    gs.last_drawn_tile = None
    assert gs.discard_waits(0) == {}


def test_fixed_eggs_and_multiple_waits_use_same_rule_engine():
    gs = table()
    gs.players[0].eggs = [
        {'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'WEST']},
        {'kind': 'dragon', 'tiles': ['RED', 'GREEN', 'WHITE']},
        {'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']},
    ]
    gs.players[0].hand = ['CHARACTERS_2', 'CHARACTERS_3', 'CHARACTERS_4', 'CHARACTERS_5', 'NORTH']
    assert gs.discard_waits(0)['NORTH'] == ['CHARACTERS_2', 'CHARACTERS_5']
    assert gs.possible_remaining_counts(0)['CHARACTERS_1'] == 3


def test_chow_single_restriction_still_applies_to_discard_preview():
    gs = table()
    gs.players[0].melds = [['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']]
    gs.players[0].eggs = [
        {'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'WEST']},
        {'kind': 'dragon', 'tiles': ['RED', 'GREEN', 'WHITE']},
        {'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']},
    ]
    gs.players[0].hand = ['CHARACTERS_2', 'CHARACTERS_2']
    assert gs.discard_waits(0) == {}


def test_possible_counts_ignore_hidden_hands_wall_and_other_concealed_kongs():
    gs = table()
    gs.players[1].hand = ['CIRCLES_9']
    gs.players[1].melds = [['NORTH'] * 4]
    gs.players[1].concealed_kongs = {0}
    before = gs.possible_remaining_counts(0)
    assert before['CIRCLES_9'] == 1 and before['NORTH'] == 4
    assert gs.to_dict(1)['possible_remaining_counts']['CIRCLES_9'] == 3
    gs.players[1].hand = ['WHITE', 'RED', 'CIRCLES_9']
    gs.players[1].melds = [['SOUTH'] * 4]
    gs.wall.reverse()
    assert gs.possible_remaining_counts(0) == before
    # Even arbitrary wall contents do not leak through these upper bounds.
    gs.wall = ['RED'] * 12
    assert gs.possible_remaining_counts(0) == before


def test_counts_include_own_concealed_kong_visible_melds_and_every_egg_copy():
    gs = table()
    gs.players[0].melds = [['NORTH'] * 4]
    gs.players[0].concealed_kongs = {0}
    gs.players[1].melds = [['RED'] * 4]
    gs.players[2].eggs = [{'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'WEST', 'EAST']}]
    gs.discards[3] = ['EAST']
    counts = gs.possible_remaining_counts(0)
    assert counts['NORTH'] == counts['RED'] == 0
    assert counts['EAST'] == 1
    assert counts['SOUTH'] == 3
    assert len(counts) == len(PLAYABLE_TILES) == 34
    assert all(0 <= number <= 4 for number in counts.values())


def test_unknown_new_treasure_is_not_subtracted_but_known_old_and_new_are():
    gs = table()
    gs.treasure.revealed_tiles = ['WHITE', 'RED']
    gs.treasure.tile = 'RED'
    assert gs.possible_remaining_counts(0)['WHITE'] == 3
    assert gs.possible_remaining_counts(0)['RED'] == 4
    gs.players[0].declared_ready = True
    assert gs.possible_remaining_counts(0)['RED'] == 3
    gs.players[0].declared_ready = False
    gs.phase = 'ended'
    assert gs.possible_remaining_counts(0)['RED'] == 3


def test_pending_extension_is_counted_once_and_normal_discard_not_twice():
    gs = table()
    gs.phase = 'claiming'
    gs.players[1].melds = [['RED'] * 3]
    gs._pending_extension = {'kind': 'kong', 'player_idx': 1, 'index': 0, 'tile': 'RED'}
    gs.last_discard = 'RED'
    assert gs.possible_remaining_counts(0)['RED'] == 0
    gs._pending_extension = None
    gs.players[1].melds = []
    gs.discards[1] = ['RED']
    assert gs.possible_remaining_counts(0)['RED'] == 3


def test_ended_counts_only_public_winner_and_own_hand_not_hidden_losing_hands():
    gs = table()
    gs.phase = 'ended'
    gs.winner = 'b'
    gs.players[1].hand = ['GREEN', 'GREEN']
    gs.players[2].hand = ['GREEN']
    gs.players[2].melds = [['NORTH'] * 4]
    gs.players[2].concealed_kongs = {0}
    assert gs.possible_remaining_counts(0)['GREEN'] == 1  # own one + public winner two
    assert gs.possible_remaining_counts(0)['NORTH'] == 0
    gs.winner = 'a'
    assert gs.possible_remaining_counts(0)['GREEN'] == 3  # own winning hand counted once


def test_cache_is_bounded_uses_unique_discards_and_returns_independent_lists(monkeypatch):
    gs = table()
    original = game_module.waiting_tiles
    calls = []
    def tracked(hand, melds, eggs):
        calls.append(tuple(hand))
        return original(hand, melds, eggs)
    monkeypatch.setattr(game_module, 'waiting_tiles', tracked)
    expected = deepcopy(gs.discard_waits(0))
    assert len(calls) == len(set(gs.players[0].hand))
    first = len(calls)
    returned = gs.discard_waits(0)
    returned['GREEN'].clear()
    gs.discards[1].append('WHITE')
    gs.players[2].hand = ['RED'] * 3
    assert gs.discard_waits(0) == expected and len(calls) == first
    gs.players[0].hand[-1] = 'WHITE'
    assert 'WHITE' in gs.discard_waits(0) and len(calls) > first
    assert len(gs._discard_waits_cache) == 1


@pytest.mark.asyncio
async def test_action_required_matches_owner_state_and_does_not_broadcast_private_preview(monkeypatch):
    gs = table()
    sockets = {pid: SimpleNamespace(send_json=AsyncMock()) for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _: SimpleNamespace(game_state=gs)))
    monkeypatch.setattr(api, '_connections', {gs.room_id: sockets})
    await api._send_action_required(gs.room_id, 0)
    payload = sockets['a'].send_json.await_args.args[0]
    state = gs.to_dict(0)
    assert payload['discard_waits'] == state['discard_waits']
    assert payload['possible_remaining_counts'] == state['possible_remaining_counts']
    for pid in 'bcd':
        sockets[pid].send_json.assert_not_awaited()
