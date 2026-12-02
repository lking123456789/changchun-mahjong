"""Treasure stays private until settlement, then becomes a stable public record."""
from collections import Counter
from copy import deepcopy

import pytest

from api import routes, websocket as api
from game.game_state import GameState
from game.room_manager import Room, RoomManager


def waiting_hand():
    return (['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
            + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7']
            + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9'] + ['RED'])


def base_game(active='GREEN'):
    gs = GameState('treasure-end', list('abcd'))
    gs.wall.sort()
    original = Counter(gs.wall)
    gs.players[0].hand = waiting_hand()
    for tile in gs.players[0].hand:
        gs.wall.remove(tile)
    for player in gs.players[1:]:
        player.hand = [gs.wall.pop(0) for _ in range(13)]
    # The old and new indicators are physical tiles removed from the wall.
    for tile in ['WHITE', 'CIRCLES_9', active]:
        gs.wall.remove(tile)
        gs.wall.append(tile)
        gs.treasure.reveal(gs.wall)
    gs.current_turn = 0
    gs.phase = 'drawing'
    return gs, original


def front_tile(gs, tile):
    gs.wall.remove(tile)
    gs.wall.insert(0, tile)


def finish(mode):
    gs, original = base_game('RED' if mode == 'tong' else 'GREEN')
    if mode in ('tong', 'mo'):
        gs.players[0].declared_ready = True
        if mode == 'mo':
            front_tile(gs, 'GREEN')
        gs.draw_tile(0)
        assert gs.phase == 'winning'
        assert gs.to_dict(1)['treasure']['active_tile'] is None
        gs.declare_win(0)
    elif mode == 'self':
        front_tile(gs, 'RED')
        gs.draw_tile(0)
        gs.declare_win(0)
    elif mode == 'ron':
        gs.wall.remove('RED')
        gs.players[1].hand.append('RED')
        gs.phase = 'discarding'
        gs.current_turn = 1
        gs.last_drawn_tile = 'RED'
        gs.discard_tile(1, 'RED')
        gs.declare_win(0)
        for idx in list(gs._pending_claims - gs._skipped_claims):
            if gs.phase == 'claiming':
                gs.skip_claim(idx)
    else:
        for idx, tile in enumerate(gs.wall[:-9]):
            gs.discards[idx % 4].append(tile)
        gs.wall = gs.wall[-9:]
        gs.draw_tile(0)
    assert gs.phase == 'ended'
    physical = Counter(gs.wall + gs.treasure.revealed_tiles)
    for player in gs.players:
        physical.update(player.hand)
        for meld in player.melds:
            physical.update(meld)
        for egg in player.eggs:
            physical.update(egg['tiles'])
    for pile in gs.discards:
        physical.update(pile)
    assert physical == original
    return gs


class Socket:
    def __init__(self):
        self.messages = []

    async def send_json(self, message):
        self.messages.append(message)


def service(monkeypatch, gs):
    manager = RoomManager()
    room = Room(gs.room_id, '宝牌记录', human_players=list('abcd'), seats=list('abcd'),
                host_id='a', managed=True, game_state=gs, status='playing', round_number=1, circles=8)
    room.cumulative_scores = {pid: 1000 for pid in 'abcd'}
    manager._rooms[room.id] = room
    sockets = {pid: Socket() for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', manager)
    monkeypatch.setattr(routes, 'room_manager', manager)
    monkeypatch.setattr(api, '_connections', {room.id: sockets})
    monkeypatch.setattr(api, '_turn_drivers', set())
    monkeypatch.setattr(api, '_turn_resume_requested', set())
    monkeypatch.setattr(api, '_claim_window_active', set())
    monkeypatch.setattr(api, '_ai_takeover_tasks', {})
    return manager, room, sockets


@pytest.mark.parametrize('phase', ['drawing', 'discarding', 'claiming', 'winning', 'ended'])
def test_treasure_permission_changes_only_after_end(phase):
    gs, _ = base_game()
    gs.players[0].declared_ready = True
    gs.phase = phase
    expected = {'expired_tiles': ['WHITE', 'CIRCLES_9'], 'active_tile': 'GREEN', 'indicator_count': 3}
    assert gs.to_dict(0)['treasure'] == expected
    for viewer in (1, 2, 3, None):
        actual = gs.to_dict(viewer)['treasure']
        assert actual == {**expected, 'active_tile': 'GREEN' if phase == 'ended' else None}
    assert api._winning_detail(gs)['treasure']['active_tile'] == ('GREEN' if phase == 'ended' else None)


@pytest.mark.asyncio
@pytest.mark.parametrize('mode', ['self', 'ron', 'tong', 'mo', 'draw'])
async def test_all_settlements_store_and_broadcast_public_treasure_without_changing_tiles(monkeypatch, mode):
    gs = finish(mode)
    _manager, room, sockets = service(monkeypatch, gs)
    treasure = deepcopy(gs.treasure.view_for(True))
    before_wall = list(gs.wall)
    await api._handle_game_over(room.id)
    assert gs.wall == before_wall
    assert room.hand_results[0]['treasure'] == treasure
    assert room.results()['hands'][0]['treasure'] == treasure
    for socket in sockets.values():
        outcome = next(message for message in socket.messages if message['type'] == 'game_over')
        assert outcome['treasure'] == treasure
    assert all(gs.to_dict(viewer)['treasure'] == treasure for viewer in (0, 1, 2, 3, None))


@pytest.mark.asyncio
async def test_treasure_history_is_detached_from_current_indicators_and_next_hand(monkeypatch):
    gs = finish('mo')
    manager, room, sockets = service(monkeypatch, gs)
    await api._handle_game_over(room.id)
    saved = deepcopy(room.hand_results[0]['treasure'])
    gs.treasure.revealed_tiles.append('EAST')
    gs.treasure.tile = 'EAST'
    assert room.hand_results[0]['treasure'] == saved
    assert next(msg for msg in sockets['a'].messages if msg['type'] == 'game_over')['treasure'] == saved
    for player_id in 'abcd':
        manager.ready_next_round(room.id, player_id, 1)
    fresh = room.game_state
    assert fresh is not gs
    assert fresh.to_dict(0)['treasure'] == {'expired_tiles': [], 'active_tile': None, 'indicator_count': 0}
    fresh.treasure.reveal(fresh.wall)
    assert room.hand_results[0]['treasure'] == saved


def test_no_treasure_and_old_history_remain_empty_or_unknown():
    gs = GameState('empty', list('abcd'))
    gs.phase = 'ended'
    assert api._winning_detail(gs)['treasure'] == {'expired_tiles': [], 'active_tile': None, 'indicator_count': 0}
    room = Room('old', '旧记录', seats=list('abcd'), hand_results=[{'round_number': 1, 'winner_id': None}])
    assert 'treasure' not in room.results()['hands'][0]


@pytest.mark.asyncio
async def test_nonready_reconnect_receives_same_public_treasure(monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    gs = finish('tong')
    _manager, room, _sockets = service(monkeypatch, gs)
    await api._handle_game_over(room.id)
    expected = room.hand_results[0]['treasure']
    with TestClient(app) as client:
        with client.websocket_connect(f'/ws/{room.id}/b') as connection:
            state = connection.receive_json()
            assert state['type'] == 'game_state'
            assert not state['state']['players'][1]['declared_ready']
            assert state['state']['treasure'] == expected
            ended = connection.receive_json()
            assert ended['type'] == 'game_over' and ended['treasure'] == expected
