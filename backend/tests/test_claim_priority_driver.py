"""Early claim resolution through the actual WebSocket action driver."""
import asyncio
from copy import deepcopy
from unittest.mock import AsyncMock

import pytest

from api import websocket as api
from game.game_state import GameState
from game.room_manager import Room, RoomManager
from game.tiles import build_deck, is_flower_tile


SAFE = ['BAMBOO_2','BAMBOO_4','BAMBOO_6','BAMBOO_8',
        'CIRCLES_1','CIRCLES_4','CIRCLES_7',
        'CHARACTERS_2','CHARACTERS_5','CHARACTERS_8','EAST','SOUTH','WEST']
CHOW = ['WHITE' if tile == 'CIRCLES_4' else tile for tile in SAFE[:11]] + ['CIRCLES_4','CIRCLES_5']
PUNG = SAFE[:10] + ['GREEN','CIRCLES_3','CIRCLES_3']
WIN = ['BAMBOO_1']*3 + ['CIRCLES_1','CIRCLES_2',
       'CHARACTERS_4','CHARACTERS_5','CHARACTERS_6',
       'BAMBOO_7','BAMBOO_8','BAMBOO_9','RED','RED']
OTHER_WIN = ['CHARACTERS_1']*3 + ['BAMBOO_2','BAMBOO_3','BAMBOO_4',
             'CHARACTERS_7','CHARACTERS_8','CHARACTERS_9',
             'CIRCLES_1','CIRCLES_2','RED','RED']


class Socket:
    def __init__(self):
        self.messages = []

    async def send_json(self, value):
        self.messages.append(deepcopy(value))


def claim_state(hands):
    gs = GameState('priority-driver', list('abcd'))
    gs.wall = [tile for tile in build_deck() if not is_flower_tile(tile)]
    gs.wall.remove('CIRCLES_3')
    for player, hand in zip(gs.players, hands):
        assert len(hand) == 13
        player.hand = list(hand)
        player.egg_opportunity.finish()
        for tile in hand:
            gs.wall.remove(tile)
    gs.current_turn = 0
    gs.last_discard_player = 0
    gs.last_discard = 'CIRCLES_3'
    gs.discards[0] = ['CIRCLES_3']
    gs._open_claim_window()
    return gs


@pytest.fixture
def wire(monkeypatch):
    manager = RoomManager()
    sockets = {pid: Socket() for pid in 'abcd'}
    monkeypatch.setattr(api, 'room_manager', manager)
    monkeypatch.setattr(api, '_connections', {'priority-driver': sockets})
    monkeypatch.setattr(api, '_claim_window_active', set())
    monkeypatch.setattr(api, '_turn_drivers', set())
    monkeypatch.setattr(api, '_turn_resume_requested', set())
    monkeypatch.setattr(api, '_ai_takeover_tasks', {})
    monkeypatch.setattr(api, 'CLAIM_TIMEOUT', 30)
    monkeypatch.setattr(api, 'AI_DELAY_MIN', 0)
    monkeypatch.setattr(api, 'AI_DELAY_MAX', 0)

    def start(hands):
        gs = claim_state(hands)
        room = Room(gs.room_id, 'priority', human_players=list('abcd'), seats=list('abcd'),
                    host_id='a', game_state=gs, status='playing', round_number=1,
                    cumulative_scores={pid:1000 for pid in 'abcd'})
        manager._rooms[room.id] = room
        return gs, room, sockets
    return start


async def until(predicate, timeout=1):
    async def wait():
        while not predicate():
            await asyncio.sleep(.002)
    await asyncio.wait_for(wait(), timeout)


async def choose(room, sockets, pid, kind, **data):
    await api._handle_message(room.id, pid, sockets[pid],
        {'type':kind,'claim_generation':room.game_state.claim_generation,**data})


async def drained(room):
    await until(lambda:room.id not in api._claim_window_active and room.id not in api._turn_drivers)
    await asyncio.sleep(0)


@pytest.mark.asyncio
async def test_sender_omits_skip_only_people_while_other_players_can_respond(wire):
    gs, room, sockets = wire([SAFE, CHOW, PUNG, SAFE])
    assert gs.get_available_actions(3) == ['skip']
    await api._send_claim_window(room.id, gs.last_discard)
    assert not sockets['a'].messages and not sockets['d'].messages
    assert sockets['b'].messages[-1]['actions'] == ['skip', 'chow']
    assert 'pung' in sockets['c'].messages[-1]['actions']


@pytest.mark.asyncio
async def test_all_skip_only_people_advance_without_any_pass_prompt(wire):
    gs, room, sockets = wire([SAFE, SAFE, SAFE, SAFE])
    assert all(gs.get_available_actions(index)==['skip'] for index in (1,2,3))
    before=len(gs.wall)
    await asyncio.wait_for(api._handle_claim_window(room.id),.5)
    await until(lambda:gs.phase=='discarding' and gs.current_turn==1)
    await drained(room)
    assert len(gs.wall)==before-1
    assert not any(message['type']=='claim_window' for socket in sockets.values() for message in socket.messages)
    assert any(message['type']=='action_required' for message in sockets['b'].messages)


def test_reconnect_does_not_show_a_pass_only_prompt(wire,monkeypatch):
    from fastapi.testclient import TestClient
    from main import app
    gs, room, _ = wire([SAFE, CHOW, PUNG, SAFE])
    monkeypatch.setattr(api, '_delayed_ai_takeover', AsyncMock())
    with TestClient(app) as client:
        with client.websocket_connect(f'/ws/{room.id}/d') as socket:
            initial=socket.receive_json()
            assert initial['type']=='game_state' and initial['state']['available_actions']==['skip']
            assert socket.receive_json()['type']=='room_update'
            assert gs.phase=='claiming'  # The eligible players still have their choices.


@pytest.mark.asyncio
async def test_win_settles_without_waiting_for_a_human_chow(wire):
    gs, room, sockets = wire([SAFE, CHOW, WIN, SAFE])
    assert 'chow' in gs.get_available_actions(1)
    task = asyncio.create_task(api._handle_claim_window(room.id))
    await until(lambda:any(m['type']=='claim_window' for m in sockets['b'].messages))
    await choose(room,sockets,'c','win')
    await asyncio.wait_for(task,.5)
    assert gs.winner=='c' and room.status=='ended'
    assert len(room.hand_results)==1
    assert sum(room.last_chip_changes.values())==0
    assert sum(m['type']=='game_over' for m in sockets['b'].messages)==1
    ended = next(m['state'] for m in reversed(sockets['b'].messages) if m['type']=='game_state')
    assert ended['phase']=='ended' and ended['available_actions']==[]


@pytest.mark.asyncio
@pytest.mark.parametrize('higher_choice',['win','skip'])
async def test_pung_waits_only_for_the_unanswered_win_and_clears_lower_ui(wire,higher_choice):
    gs, room, sockets = wire([SAFE, CHOW, PUNG, WIN])
    task = asyncio.create_task(api._handle_claim_window(room.id))
    await until(lambda:any(m['type']=='claim_window' for m in sockets['d'].messages))
    await choose(room,sockets,'c','pung')
    assert gs.phase=='claiming'
    assert 1 in gs._skipped_claims and 3 not in gs._skipped_claims
    update = next(m['state'] for m in reversed(sockets['b'].messages) if m['type']=='game_state')
    assert update['available_actions']==[]
    await choose(room,sockets,'d',higher_choice)
    await asyncio.wait_for(task,.5)
    if higher_choice=='win':
        assert gs.winner=='d' and len(room.hand_results)==1
    else:
        assert gs.phase=='discarding' and gs.current_turn==2
        assert gs.players[2].melds==[['CIRCLES_3']*3]
        assert not room.hand_results
    await drained(room)


@pytest.mark.asyncio
async def test_far_win_still_waits_for_the_nearer_eligible_winner(wire):
    gs, room, sockets = wire([SAFE, WIN, PUNG, OTHER_WIN])
    task = asyncio.create_task(api._handle_claim_window(room.id))
    await until(lambda:any(m['type']=='claim_window' for m in sockets['b'].messages))
    await choose(room,sockets,'d','win')
    assert gs.phase=='claiming' and gs.winner is None
    assert 2 in gs._skipped_claims
    await choose(room,sockets,'b','win')
    await asyncio.wait_for(task,.5)
    assert gs.winner=='b' and len(room.hand_results)==1


@pytest.mark.asyncio
async def test_immediate_next_discard_gets_its_own_driver_and_rejects_old_packet(wire):
    next_pung = SAFE[:11]+['GREEN','GREEN']
    gs, room, sockets = wire([SAFE, CHOW, PUNG, next_pung])
    old_generation=gs.claim_generation
    old_task=asyncio.create_task(api._handle_claim_window(room.id))
    await until(lambda:room.id in api._claim_window_active)
    await choose(room,sockets,'c','pung')
    assert gs.phase=='discarding'
    await api._handle_message(room.id,'c',sockets['c'],{'type':'discard','tile':'GREEN'})
    assert gs.phase=='claiming' and gs.claim_generation==old_generation+1
    await asyncio.wait_for(old_task,.5)
    await until(lambda:any(m['type']=='claim_window' and m['claim_generation']==gs.claim_generation for m in sockets['d'].messages))
    await api._handle_message(room.id,'b',sockets['b'],{'type':'chow','tiles':['CIRCLES_4','CIRCLES_5'],'claim_generation':old_generation})
    assert sockets['b'].messages[-1]['type']=='error'
    assert gs.last_discard=='GREEN' and 3 not in gs._skipped_claims
    await choose(room,sockets,'d','pung')
    await drained(room)
    assert gs.phase=='discarding' and gs.current_turn==3
    assert gs.players[3].melds==[['GREEN']*3]


@pytest.mark.asyncio
async def test_slow_claim_send_cannot_mix_old_tile_with_new_generation(wire):
    gs, room, sockets = wire([SAFE, CHOW, PUNG, SAFE])
    entered, release=asyncio.Event(),asyncio.Event()
    original=sockets['b'].send_json
    async def slow_send(payload):
        await original(payload)
        entered.set()
        await release.wait()
    sockets['b'].send_json=slow_send
    task=asyncio.create_task(api._send_claim_window(room.id,'CIRCLES_3'))
    await entered.wait()
    gs.last_discard='GREEN';gs.last_discard_player=2;gs._open_claim_window()
    release.set();await task
    assert not sockets['c'].messages and not sockets['d'].messages
    assert sockets['b'].messages[0]['tile']=='CIRCLES_3'
    assert sockets['b'].messages[0]['claim_generation']==1


@pytest.mark.asyncio
async def test_replaced_hand_resumes_after_old_claim_owner_exits(wire,monkeypatch):
    gs, room, sockets = wire([SAFE, CHOW, PUNG, SAFE])
    entered, release=asyncio.Event(),asyncio.Event()
    real_send=api._send_claim_window
    calls=[]
    async def gated_prompt(room_id,tile):
        calls.append(room.game_state)
        await real_send(room_id,tile)
        if len(calls)==1:
            entered.set();await release.wait()
    monkeypatch.setattr(api,'_send_claim_window',gated_prompt)
    old_task=asyncio.create_task(api._handle_claim_window(room.id))
    await entered.wait()
    fresh=claim_state([SAFE,CHOW,PUNG,SAFE]);room.game_state=fresh;room.round_number=2
    await api._continue_game(room.id)
    assert calls==[gs]
    release.set();await asyncio.wait_for(old_task,.5)
    await until(lambda:len(calls)==2)
    assert calls[1] is fresh
    await choose(room,sockets,'c','pung')
    await drained(room)
    assert fresh.phase=='discarding' and fresh.current_turn==2
