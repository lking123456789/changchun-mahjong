"""A finished match links to one new room with the same players and settings."""
import asyncio
from copy import deepcopy

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import routes, websocket as api
from game.room_manager import RoomManager


@pytest.fixture
def setup(monkeypatch):
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(api, 'room_manager', manager)
    monkeypatch.setattr(api, '_connections', {})
    monkeypatch.setattr(api, '_ai_takeover_tasks', {})
    room = manager.create_room('朋友桌', 'host', circles=4, starting_score=500, display_name='房主昵称')
    manager.join_room(room.id, 'friend', display_name='好友昵称')
    manager.add_bot(room.id, 'host', 2)
    manager.add_bot(room.id, 'host', 3)
    room.seats = ['friend', 'ai_player_2', 'host', 'ai_player_3']
    room.status = 'ended'
    room.round_number = 18
    room.dealer_advances = 16
    room.cumulative_scores = {'host': 800, 'friend': 450, 'ai_player_2': 350, 'ai_player_3': 400}
    room.hand_results = [{'round_number': 18, 'winner_id': 'host', 'win_type': '通宝胡',
                          'chip_changes': {'host': 300, 'friend': -50, 'ai_player_2': -150, 'ai_player_3': -100}}]
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    app.include_router(api.router)
    with TestClient(app) as client:
        yield manager, room, client


def test_any_human_creates_shared_preparation_with_same_people_names_host_and_settings(setup):
    manager, old, client = setup
    old_scores, old_hands = deepcopy(old.cumulative_scores), deepcopy(old.hand_results)
    response = client.post(f'/api/rooms/{old.id}/rematch', json={'player_id': 'friend'})
    assert response.status_code == 200
    data = response.json()
    fresh = manager.require_room(data['id'])
    assert fresh is not old and fresh.id != old.id
    assert fresh.status == 'waiting' and fresh.round_number == fresh.dealer_advances == 0
    assert fresh.game_state is None and fresh.hand_results == [] and fresh.next_seats is None
    assert fresh.host_id == old.host_id == 'host'
    assert fresh.seats == old.seats and fresh.seats is not old.seats
    assert fresh.human_players == ['friend', 'host']
    assert fresh.player_names == old.player_names and fresh.player_names is not old.player_names
    assert data['settings'] == {'circles': 4, 'starting_score': 500, 'seat_count': 4}
    assert all(player['score'] == 500 and player['net_score'] == player['wins'] == 0
               for player in fresh.results()['players'])
    assert old.cumulative_scores == old_scores and old.hand_results == old_hands
    assert old.status == 'ended' and old.round_number == 18
    assert old.rematch_room_id == fresh.id
    assert fresh.rematch_source_id == old.id
    assert set(fresh.rematch_required_ids) == {'host', 'friend'}
    assert fresh.rematch_returned_ids == {'friend'}
    assert client.get(f'/api/rooms/{old.id}/results').json()['rematch_room_id'] == fresh.id
    assert client.get(f'/api/rooms/{old.id}').json()['rematch_room_id'] == fresh.id


def test_every_click_returns_same_room_even_after_new_room_configuration_changes(setup):
    manager, old, client = setup
    fresh = manager.rematch_room(old.id, 'host')
    manager.update_settings(fresh.id, 'host', starting_score=0, circles=8)
    manager.update_player_name(fresh.id, 'friend', '新一场昵称')
    for pid in ['host', 'friend', 'host', 'friend']:
        response = client.post(f'/api/rooms/{old.id}/rematch', json={'player_id': pid})
        assert response.json()['id'] == fresh.id
    assert len(manager.get_rooms()) == 2
    assert old.player_names['friend'] == '好友昵称'
    assert old.starting_score == 500 and old.circles == 4
    manager.set_preparation_ready(fresh.id, 'friend', True)
    manager.start_game(fresh.id, 'host')
    assert fresh.status == 'playing' and set(fresh.cumulative_scores.values()) == {0}
    assert fresh.round_number == 1 and fresh.hand_results == []
    assert manager.rematch_room(old.id, 'friend') is fresh


@pytest.mark.parametrize('pid', ['spectator', 'ai_player_2', 'unknown'])
def test_only_original_seated_humans_can_rematch(setup, pid):
    manager, old, client = setup
    response = client.post(f'/api/rooms/{old.id}/rematch', json={'player_id': pid})
    assert response.status_code == 403
    assert old.rematch_room_id is None and len(manager.get_rooms()) == 1


@pytest.mark.parametrize('status,advances', [('playing', 16), ('ended', 15), ('waiting', 0)])
def test_match_must_have_ended_and_completed_all_circles(setup, status, advances):
    manager, old, client = setup
    old.status, old.dealer_advances = status, advances
    response = client.post(f'/api/rooms/{old.id}/rematch', json={'player_id': 'host'})
    assert response.status_code == 400
    assert old.rematch_room_id is None and len(manager.get_rooms()) == 1


def test_non_host_may_create_rematch_but_first_start_still_belongs_to_host(setup):
    manager, old, _ = setup
    fresh = manager.rematch_room(old.id, 'friend')
    with pytest.raises(PermissionError):
        manager.start_game(fresh.id, 'friend')
    assert fresh.status == 'waiting'


@pytest.mark.asyncio
async def test_concurrent_endpoint_requests_create_one_new_room(setup):
    manager, old, _ = setup
    responses = await asyncio.gather(*(routes.rematch_room(old.id, routes.JoinRoomRequest(player_id=pid))
                                       for pid in ['friend', 'host', 'friend', 'host']))
    assert len({response['id'] for response in responses}) == 1
    assert len(manager.get_rooms()) == 2


def test_host_cannot_start_until_every_original_human_returns(setup):
    manager, old, client = setup
    data = client.post(f'/api/rooms/{old.id}/rematch', json={'player_id':'host'}).json()
    fresh = manager.require_room(data['id'])
    assert data['rematch_returned_ids'] == ['host']
    assert set(data['rematch_required_ids']) == {'host', 'friend'}
    with pytest.raises(ValueError, match='所有真人玩家回到房间'):
        manager.start_game(fresh.id, 'host')
    assert fresh.status == 'waiting' and fresh.round_number == 0
    assert manager.rematch_room(old.id, 'friend') is fresh
    manager.set_preparation_ready(fresh.id, 'friend', True)
    manager.start_game(fresh.id, 'host')
    assert fresh.status == 'playing' and fresh.round_number == 1
    assert {p.id for p in fresh.game_state.players} == set(old.seats)


def test_direct_join_marks_original_human_return_but_reading_room_does_not(setup):
    manager, old, client = setup
    fresh = manager.rematch_room(old.id, 'host')
    client.get(f'/api/rooms/{fresh.id}')
    assert fresh.rematch_returned_ids == {'host'}
    joined = client.post(f'/api/rooms/{fresh.id}/join', json={'player_id':'friend'})
    assert joined.status_code == 200
    assert set(joined.json()['room']['rematch_returned_ids']) == {'host', 'friend'}
    manager.set_preparation_ready(fresh.id, 'friend', True)
    manager.start_game(fresh.id, 'host')
    assert fresh.round_number == 1


def test_archived_completed_match_sends_results_destination_on_real_websocket(setup):
    _, old, client = setup
    assert old.game_state is None and old.match_complete
    with client.websocket_connect(f'/ws/{old.id}/host') as socket:
        assert socket.receive_json() == {'type':'match_archived', 'room_id':old.id}
    assert old.game_state is None and old.status == 'ended'
