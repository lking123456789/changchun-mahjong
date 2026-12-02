"""Only the active human's report-ready prompt exposes its legal wait kinds."""
from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest

from api import websocket as api
from game.game_state import GameState


def table():
    gs = GameState('ready-waits', list('abcd'))
    gs.players[0].hand = (['BAMBOO_8'] * 2 + ['BAMBOO_9'] * 2 + ['CIRCLES_3'] * 2
                          + ['CIRCLES_5'] * 2 + ['CIRCLES_9'] * 3 + ['CHARACTERS_3'] * 2)
    gs.current_turn = 0
    gs.phase = 'drawing'
    return gs


def test_luxury_waits_match_the_actual_server_ready_action():
    gs = table()
    state = gs.to_dict(0)
    assert state['ready_available'] and 'ready' in state['available_actions']
    assert state['ready_waits'] == ['CIRCLES_9'] == gs._waits(0)


def test_other_players_and_spectators_never_receive_the_current_players_waits():
    gs = table()
    gs.players[1].hand = list(gs.players[0].hand)
    for viewer in (1, 2, 3, None):
        assert gs.to_dict(viewer)['ready_waits'] == []
        assert not gs.to_dict(viewer)['ready_available']


def test_waits_disappear_after_the_choice_or_when_autoplay_owns_the_turn():
    gs = table()
    for phase in ('discarding', 'claiming', 'winning', 'ended'):
        gs.phase = phase
        assert gs.to_dict(0)['ready_waits'] == []
    gs.phase = 'drawing'
    gs.players[0].auto_play = True
    assert gs.to_dict(0)['ready_waits'] == []
    gs.players[0].auto_play = False
    gs.players[0].declared_ready = True
    assert gs.to_dict(0)['ready_waits'] == []
    gs.players[0].declared_ready = False
    gs.players[0].hand = ['RED']
    assert gs.to_dict(0)['ready_waits'] == []


def test_multiple_legal_waits_are_all_reported_without_mutating_the_hand():
    gs = table()
    gs.players[0].eggs = [
        {'kind': 'wind', 'tiles': ['EAST', 'SOUTH', 'WEST']},
        {'kind': 'dragon', 'tiles': ['RED', 'GREEN', 'WHITE']},
        {'kind': 'one', 'tiles': ['BAMBOO_1', 'CIRCLES_1', 'CHARACTERS_1']},
    ]
    gs.players[0].hand = ['CHARACTERS_2', 'CHARACTERS_3', 'CHARACTERS_4', 'CHARACTERS_5']
    before = list(gs.players[0].hand)
    assert gs.to_dict(0)['ready_waits'] == ['CHARACTERS_2', 'CHARACTERS_5']
    assert gs.players[0].hand == before


@pytest.mark.asyncio
async def test_action_required_carries_same_waits_only_to_the_current_human(monkeypatch):
    gs = table()
    sockets = {pid: SimpleNamespace(send_json=AsyncMock()) for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _: SimpleNamespace(game_state=gs)))
    monkeypatch.setattr(api, '_connections', {gs.room_id: sockets})
    await api._send_action_required(gs.room_id, 0)
    payload = sockets['a'].send_json.await_args.args[0]
    assert payload['ready_waits'] == gs.to_dict(0)['ready_waits'] == ['CIRCLES_9']
    for pid in 'bcd':
        sockets[pid].send_json.assert_not_awaited()
    gs.players[0].auto_play = True
    await api._send_action_required(gs.room_id, 0)
    assert sockets['a'].send_json.await_args.args[0]['ready_waits'] == []
