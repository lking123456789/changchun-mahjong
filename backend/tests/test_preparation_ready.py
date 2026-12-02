"""Non-host humans explicitly prepare before the host starts a fresh match."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from api import routes
from game.room_manager import RoomManager


@pytest.fixture
def table(monkeypatch):
    manager = RoomManager()
    monkeypatch.setattr(routes, 'room_manager', manager)
    room = manager.create_room('ready', 'host')
    manager.join_room(room.id, 'friend')
    manager.join_room(room.id, 'friend2')
    manager.add_bot(room.id, 'host', 3)
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    with TestClient(app) as client:
        yield manager, room, client


def test_members_prepare_cancel_and_duplicate_idempotently(table):
    manager, room, client = table
    assert room.preparation_required_ids == ['friend', 'friend2']
    for value in (True, True):
        response = client.patch(f'/api/rooms/{room.id}/ready', json={'player_id':'friend','ready':value})
        assert response.status_code == 200
        assert response.json()['preparation_ready_ids'] == ['friend']
    assert manager.set_preparation_ready(room.id, 'friend', False) is room
    manager.set_preparation_ready(room.id, 'friend', False)
    assert not room.preparation_ready_ids and not room.next_round_ready_ids


def test_host_cannot_bypass_pending_players_via_direct_or_rest_start(table):
    manager, room, client = table
    manager.set_preparation_ready(room.id, 'friend', True)
    response = client.post(f'/api/rooms/{room.id}/start', json={'player_id':'host'})
    assert response.status_code == 400 and '准备' in response.json()['detail']
    with pytest.raises(ValueError, match='准备'):
        manager.start_game(room.id, 'host')
    assert room.status == 'waiting' and room.game_state is None
    manager.set_preparation_ready(room.id, 'friend2', True)
    manager.start_game(room.id, 'host')
    assert room.status == 'playing' and room.round_number == 1
    assert not room.preparation_ready_ids
    assert set(room.next_round_required_ids) == {'host','friend','friend2'}
    assert not room.next_round_ready_ids


@pytest.mark.parametrize('ready', [0,1,'true','false',None,[],{}])
def test_ready_type_is_strict_in_api_and_manager(table, ready):
    manager, room, client = table
    assert client.patch(f'/api/rooms/{room.id}/ready', json={'player_id':'friend','ready':ready}).status_code == 422
    with pytest.raises(ValueError):
        manager.set_preparation_ready(room.id, 'friend', ready)
    assert not room.preparation_ready_ids


@pytest.mark.parametrize('pid', ['spectator','ai_player_3','unknown'])
def test_only_seated_humans_can_change_their_own_state(table, pid):
    _, room, client = table
    assert client.patch(f'/api/rooms/{room.id}/ready', json={'player_id':pid,'ready':True}).status_code == 403
    assert not room.preparation_ready_ids


def test_host_confirms_by_start_button_and_needs_no_prepare_vote(table):
    manager, room, client = table
    assert client.patch(f'/api/rooms/{room.id}/ready', json={'player_id':'host','ready':True}).status_code == 400
    for pid in room.preparation_required_ids:
        manager.set_preparation_ready(room.id, pid, True)
    assert manager.start_game(room.id, 'host') is room.game_state


@pytest.mark.parametrize('status,round_number', [('playing',1),('ended',1),('waiting',1)])
def test_only_initial_waiting_room_accepts_prepare_changes(table, status, round_number):
    manager, room, client = table
    room.status, room.round_number = status, round_number
    assert client.patch(f'/api/rooms/{room.id}/ready', json={'player_id':'friend','ready':True}).status_code == 400
    assert not room.preparation_ready_ids


def test_actual_setting_changes_reset_readiness_same_values_and_names_do_not(table):
    manager, room, _ = table
    manager.set_preparation_ready(room.id, 'friend', True)
    manager.update_settings(room.id, 'host', circles=1, starting_score=0)
    manager.update_player_name(room.id, 'friend', '新昵称')
    assert room.preparation_ready_ids == {'friend'}
    with pytest.raises(ValueError):
        manager.update_settings(room.id, 'host', circles=8, starting_score=-1)
    assert room.preparation_ready_ids == {'friend'} and room.circles == 1
    manager.update_settings(room.id, 'host', circles=8)
    assert not room.preparation_ready_ids
    manager.set_preparation_ready(room.id, 'friend', True)
    manager.update_settings(room.id, 'host', starting_score=500)
    assert not room.preparation_ready_ids


def test_leaving_or_rejoining_never_retains_old_ready_state(table):
    manager, room, _ = table
    manager.set_preparation_ready(room.id, 'friend', True)
    manager.remove_player(room.id, 'friend')
    assert 'friend' not in room.preparation_required_ids and 'friend' not in room.preparation_ready_ids
    manager.join_room(room.id, 'friend')
    assert 'friend' in room.preparation_required_ids and 'friend' not in room.preparation_ready_ids
    manager.set_preparation_ready(room.id, 'friend', True)
    manager.set_preparation_ready(room.id, 'friend2', True)
    manager.remove_player(room.id, 'host')
    assert room.host_id == 'friend2'
    assert room.preparation_ready_ids == {'friend'}


def test_rematch_requires_returning_and_preparing_separately(table):
    manager, old, _ = table
    old.status = 'ended'
    old.dealer_advances = 4
    fresh = manager.rematch_room(old.id, 'host')
    assert not fresh.preparation_ready_ids
    manager.set_preparation_ready(fresh.id, 'friend', True)
    manager.set_preparation_ready(fresh.id, 'friend2', True)
    with pytest.raises(ValueError, match='回到房间'):
        manager.start_game(fresh.id, 'host')
    manager.rematch_room(old.id, 'friend')
    manager.rematch_room(old.id, 'friend2')
    manager.set_preparation_ready(fresh.id, 'friend2', False)
    with pytest.raises(ValueError, match='准备'):
        manager.start_game(fresh.id, 'host')
    manager.set_preparation_ready(fresh.id, 'friend2', True)
    assert manager.start_game(fresh.id, 'host') is fresh.game_state


def test_single_host_and_bots_need_no_extra_prepare_action():
    manager = RoomManager()
    room = manager.create_room('solo', 'host')
    for index in (1,2,3):
        manager.add_bot(room.id, 'host', index)
    assert room.preparation_required_ids == []
    assert manager.start_game(room.id, 'host') is room.game_state
