"""Historical self-draw and discard counts follow identity across seat changes."""
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import routes, websocket as api
from game.room_manager import Room, RoomManager
from game.game_state import GameState


IDS = ['host', 'friend', 'ai_player_2', 'ai_player_3']


def room():
    return Room('stats', 'stats', seats=list(IDS), human_players=IDS[:2], host_id='host')


def seats(ids=IDS):
    return [{'seat_index': index, 'player_id': pid, 'display_name': f'当时的{pid}'}
            for index, pid in enumerate(ids)]


def players(result):
    return {p['player_id']: p for p in result['players']}


def test_counts_self_draw_bao_discard_and_draw_after_seat_shuffle():
    table = room()
    table.hand_results = [
        {'winner_id': 'host', 'win_type': '自摸', 'win_ron': False, 'seats': seats()},
        {'winner_id': 'friend', 'win_type': '摸宝胡', 'win_ron': False, 'seats': seats()},
        {'winner_id': 'host', 'win_type': '通宝胡', 'win_ron': False, 'seats': seats()},
        {'winner_id': 'friend', 'win_type': '点炮胡', 'win_ron': True, 'win_discarder_id': 'host', 'seats': seats()},
        {'winner_id': 'ai_player_2', 'win_type': '点炮胡', 'win_ron': True, 'win_discarder_idx': 1, 'seats': seats()},
        {'winner_id': None, 'win_type': '流局', 'win_ron': None, 'seats': seats()},
    ]
    table.seats = ['ai_player_3', 'host', 'ai_player_2', 'friend']
    snapshot = deepcopy(table.hand_results)
    result = table.results()
    rows = players(result)
    assert (rows['host']['wins'], rows['host']['self_draw_wins'], rows['host']['discard_losses']) == (2, 2, 1)
    assert (rows['friend']['wins'], rows['friend']['self_draw_wins'], rows['friend']['discard_losses']) == (2, 1, 1)
    assert (rows['ai_player_2']['wins'], rows['ai_player_2']['self_draw_wins'], rows['ai_player_2']['discard_losses']) == (1, 0, 0)
    assert rows['ai_player_3']['discard_losses'] == rows['ai_player_3']['self_draw_wins'] == 0
    assert result['hands'][4]['win_discarder_id'] == 'friend'
    assert table.hand_results == snapshot


@pytest.mark.parametrize('win_type', ['自摸', '通宝胡', '摸宝胡'])
def test_legacy_self_draw_win_types_need_no_ron_field(win_type):
    table = room()
    table.hand_results = [{'winner_id': 'friend', 'win_type': win_type}]
    result = table.results()
    assert players(result)['friend']['self_draw_wins'] == 1
    assert result['hands'][0]['win_ron'] is False


@pytest.mark.parametrize('source', ['seats', 'settlement'])
def test_legacy_discarder_index_uses_historical_snapshot(source):
    table = room()
    table.seats = list(reversed(IDS))
    hand = {'winner_id': 'host', 'win_type': '点炮胡'}
    if source == 'seats':
        hand.update(win_discarder_idx=1, seats=seats())
    else:
        hand['settlement'] = {'payment_mode': 'cover', 'discarder_idx': 1, 'rows': seats()}
    table.hand_results = [hand]
    result = table.results()
    assert players(result)['friend']['discard_losses'] == 1
    assert players(result)['ai_player_2']['discard_losses'] == 0
    assert result['hands'][0]['win_discarder_id'] == 'friend'


@pytest.mark.parametrize('mode,self_draw,discarder', [('self_draw', 1, None), ('split', 0, 'friend'), ('cover', 0, 'friend')])
def test_legacy_ledger_mode_and_winner_seat_recover_missing_outcome(mode, self_draw, discarder):
    table = room()
    table.hand_results = [{'settlement': {'payment_mode': mode, 'winner_idx': 0,
                                         'discarder_idx': 1 if discarder else None, 'rows': seats()}}]
    result = table.results()
    assert players(result)['host']['wins'] == 1
    assert players(result)['host']['self_draw_wins'] == self_draw
    assert result['hands'][0]['winner_id'] == 'host'
    assert result['hands'][0]['win_discarder_id'] == discarder


def test_legacy_unknown_outcome_does_not_guess_from_current_seats_or_negative_scores():
    table = room()
    table.hand_results = [
        {'winner_id': 'host', 'winner_idx': 0},
        {'winner_id': 'friend', 'win_type': '点炮胡', 'win_discarder_idx': 0,
         'chip_changes': {'host': -8, 'friend': 8}},
    ]
    result = table.results()
    assert players(result)['host']['wins'] == 1
    assert all(p['self_draw_wins'] == p['discard_losses'] == 0 for p in result['players'])
    assert result['hands'][0]['win_ron'] is None
    assert result['hands'][1]['win_discarder_id'] is None


def test_draw_is_not_counted_even_with_stale_winner_or_discarder_metadata():
    table = room()
    table.hand_results = [
        {'winner_id': None, 'win_type': '自摸', 'win_ron': False},
        {'winner_id': 'host', 'win_type': '流局', 'win_discarder_id': 'friend'},
        {'winner_id': 'host', 'settlement': {'payment_mode': 'draw', 'discarder_idx': 1, 'rows': seats()}},
    ]
    assert all(p['wins'] == p['self_draw_wins'] == p['discard_losses'] == 0 for p in table.results()['players'])


def test_replaced_bot_records_follow_existing_predecessor_identity_contract():
    table = room()
    table.seats[2] = 'replacement'
    table.player_predecessors['replacement'] = ['ai_player_2']
    table.hand_results = [
        {'winner_id': 'ai_player_2', 'win_type': '摸宝胡', 'seats': seats()},
        {'winner_id': 'host', 'win_type': '点炮胡', 'win_discarder_idx': 2, 'seats': seats()},
    ]
    snapshot = deepcopy(table.hand_results)
    row = players(table.results())['replacement']
    assert row['wins'] == row['self_draw_wins'] == row['discard_losses'] == 1
    assert table.hand_results == snapshot


def test_results_endpoint_preserves_exact_historical_ledger_and_enriches_identity(monkeypatch):
    manager = RoomManager()
    table = room()
    manager._rooms[table.id] = table
    monkeypatch.setattr(routes, 'room_manager', manager)
    ledger = {'payment_mode': 'cover', 'discarder_idx': 1, 'rows': [
        {**entry, 'hu_net': hu, 'egg_net': egg, 'kong_net': kong, 'four_winds_net': wind,
         'other_net': 0, 'net': hu + egg + kong + wind}
        for entry, hu, egg, kong, wind in zip(seats(), [8,-8,0,0], [-1,3,-1,-1], [6,-2,-2,-2], [-3,1,1,1])
    ]}
    table.hand_results = [{'winner_id': 'host', 'win_type': '点炮胡', 'settlement': ledger, 'seats': seats()}]
    snapshot = deepcopy(table.hand_results)
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    with TestClient(app) as client:
        response = client.get('/api/rooms/stats/results')
    assert response.status_code == 200
    data = response.json()
    assert data['hands'][0]['settlement'] == ledger
    assert data['hands'][0]['win_discarder_id'] == 'friend'
    assert data['hands'][0]['win_ron'] is True
    assert table.hand_results == snapshot


@pytest.mark.asyncio
@pytest.mark.parametrize('ron,win_type', [(False,'自摸'), (False,'通宝胡'), (False,'摸宝胡'), (True,'点炮胡')])
async def test_new_settlements_store_explicit_outcome_and_discarder_id(monkeypatch, ron, win_type):
    table = room()
    table.status = 'playing'
    table.round_number = 1
    state = GameState(table.id, IDS)
    state.phase = 'ended'
    state.winner = 'host'
    state.win_ron = ron
    state.win_type = win_type
    state.win_discarder_idx = 1 if ron else None
    state.han_total = 1
    table.game_state = state
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _id: table))
    monkeypatch.setattr(api, '_broadcast', AsyncMock())
    monkeypatch.setattr(api, '_broadcast_room_update', AsyncMock())
    await api._handle_game_over(table.id)
    stored = table.hand_results[0]
    assert stored['win_ron'] is ron
    assert stored['win_discarder_id'] == ('friend' if ron else None)
    rows = players(table.results())
    assert rows['host']['self_draw_wins'] == int(not ron)
    assert rows['friend']['discard_losses'] == int(ron)
