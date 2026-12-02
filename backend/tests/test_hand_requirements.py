"""The four private HUD hints describe progress without granting a win."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from api import websocket as api
from game.changchun_rules import hand_requirement_progress
from game.game_state import GameState


WAIT = (['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
        + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7']
        + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9', 'RED'])
PAIRS = ['BAMBOO_1', 'BAMBOO_2', 'CIRCLES_2', 'CIRCLES_3', 'CHARACTERS_3', 'CHARACTERS_4', 'RED'] * 2


def game(hand):
    gs = GameState('requirements', list('abcd'))
    gs.players[0].hand = list(hand)
    gs.wall = ['CIRCLES_8'] * 40
    gs.wall[-1] = 'GREEN'
    gs.players[0].egg_opportunity.finish()
    return gs


def test_suits_use_hand_and_melds_and_report_missing_suit():
    progress = hand_requirement_progress(['CIRCLES_2', 'CHARACTERS_2', 'RED'])
    assert progress['three_suits']['missing_suits'] == ['BAMBOO']
    assert not progress['three_suits']['met']
    assert '条' in progress['three_suits']['description']
    progress = hand_requirement_progress(['CIRCLES_2', 'CHARACTERS_2'], [['BAMBOO_2'] * 3])
    assert progress['three_suits']['met'] and progress['pung']['met']
    assert not progress['terminals']['met']


def test_honor_egg_wildcard_does_not_count_as_bamboo_but_supplies_other_conditions():
    hand = ['CIRCLES_2', 'CHARACTERS_4']
    progress = hand_requirement_progress(hand, eggs=[{'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'BAMBOO_1']}])
    assert progress['three_suits']['missing_suits'] == ['BAMBOO']
    assert progress['terminals']['met'] and progress['pung']['met']
    assert progress['pung']['via'] == 'egg'


@pytest.mark.parametrize('egg', [
    {'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']},
    {'kind': 'nine', 'tiles': ['BAMBOO_9', 'CIRCLES_9', 'CHARACTERS_9']},
    {'kind': 'wild', 'tiles': ['BAMBOO_1'] * 3},
])
def test_terminal_and_wild_eggs_supply_all_three_eligibility_hints(egg):
    progress = hand_requirement_progress(['CIRCLES_5'], eggs=[egg])
    assert all(progress[key]['met'] for key in ('three_suits', 'terminals', 'pung'))
    assert progress['three_suits']['missing_suits'] == []


def test_invalid_egg_cannot_light_up_progress():
    progress = hand_requirement_progress(['CIRCLES_5'], eggs=[{'kind': 'wind', 'tiles': ['EAST', 'EAST', 'SOUTH']}])
    assert not progress['terminals']['met'] and not progress['pung']['met']


@pytest.mark.parametrize('tile', ['RED', 'GREEN', 'WHITE'])
def test_dragon_pair_substitutes_for_pung(tile):
    progress = hand_requirement_progress([tile, tile, 'CIRCLES_2'])
    assert progress['pung']['met'] and progress['pung']['via'] == 'dragon_pair'
    assert progress['terminals']['met']
    assert not hand_requirement_progress(['EAST', 'EAST', 'CIRCLES_2'])['pung']['met']


def test_identical_faces_in_separate_chows_are_not_a_pung():
    chows = [['BAMBOO_1', 'BAMBOO_2', 'BAMBOO_3']] * 3
    progress = hand_requirement_progress(['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4', 'CHARACTERS_1', 'CHARACTERS_1'], chows)
    assert progress['three_suits']['met'] and progress['terminals']['met']
    assert not progress['pung']['met']
    assert hand_requirement_progress(['BAMBOO_3'] * 3)['pung']['met']


@pytest.mark.parametrize('hand', [
    PAIRS, PAIRS[:-1],
    ['BAMBOO_8'] * 2 + ['BAMBOO_9'] * 2 + ['CIRCLES_3'] * 2 + ['CIRCLES_5'] * 2 + ['CIRCLES_9'] * 4 + ['CHARACTERS_3'] * 2,
])
def test_pairs_shape_or_wait_explains_the_pung_exemption(hand):
    progress = hand_requirement_progress(hand)
    assert progress['pung']['met'] and progress['pung']['via'] == 'seven_pairs'
    assert '豁免' in progress['pung']['description']


def test_seven_pairs_exemption_does_not_bypass_missing_terminal_or_infer_a_win():
    gs = game(['BAMBOO_2', 'BAMBOO_3', 'CIRCLES_2', 'CIRCLES_3', 'CHARACTERS_4', 'CHARACTERS_5', 'CHARACTERS_6'] * 2)
    gs.phase = 'discarding'
    gs.last_drawn_tile = 'CHARACTERS_6'
    hud = gs.hand_requirements(0)
    assert hud['three_suits']['met'] and hud['pung']['via'] == 'seven_pairs'
    assert not hud['terminals']['met'] and not hud['listening']['met']
    assert 'win' not in gs.get_available_actions(0)


def test_status_tracks_legal_wait_discard_route_declaration_and_win():
    gs = game(['BAMBOO_2', 'CHARACTERS_4', 'CIRCLES_5'])
    assert gs.hand_requirements(0)['listening']['state'] == 'not_ready'
    gs.players[0].hand = list(WAIT) + ['GREEN']
    gs.phase = 'discarding'
    gs.last_drawn_tile = 'GREEN'
    assert gs.hand_requirements(0)['listening']['state'] == 'can_listen'
    gs.players[0].hand = list(WAIT)
    gs.phase = 'drawing'
    assert gs.hand_requirements(0)['listening']['state'] == 'listening'
    assert '不强制报听' in gs.hand_requirements(0)['listening']['description']
    gs.declare_ready(0)
    assert gs.hand_requirements(0)['listening']['state'] == 'declared'
    gs.wall[0] = 'GREEN'
    gs.draw_tile(0)
    assert gs.phase == 'winning'
    assert gs.hand_requirements(0)['listening']['state'] == 'winning'
    gs.declare_win(0)
    assert gs.hand_requirements(0)['listening']['label'] == '已胡牌'


def test_requirements_are_private_and_do_not_mutate_hand_or_actions():
    gs = game(WAIT)
    hand = deepcopy(gs.players[0].hand)
    actions = gs.get_available_actions(0)
    hud = gs.to_dict(0)['hand_requirements']
    assert set(hud) == {'listening', 'three_suits', 'terminals', 'pung'}
    assert all(hud[key]['met'] for key in hud)
    assert gs.players[0].hand == hand and gs.get_available_actions(0) == actions
    assert gs.to_dict(None)['hand_requirements'] is None
    other = gs.to_dict(1)['hand_requirements']
    assert other != hud
    assert all('hand_requirements' not in player for player in gs.to_dict(1)['players'])
    hud['three_suits']['missing_suits'].append('BAMBOO')
    assert gs.hand_requirements(0)['three_suits']['missing_suits'] == []


@pytest.mark.asyncio
async def test_action_required_hud_matches_state_and_is_sent_only_to_its_owner(monkeypatch):
    gs = game(WAIT)
    sockets = {pid: SimpleNamespace(send_json=AsyncMock()) for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _: SimpleNamespace(game_state=gs)))
    monkeypatch.setattr(api, '_connections', {gs.room_id: sockets})
    await api._send_action_required(gs.room_id, 0)
    assert sockets['a'].send_json.await_args.args[0]['hand_requirements'] == gs.to_dict(0)['hand_requirements']
    for pid in 'bcd':
        sockets[pid].send_json.assert_not_awaited()
