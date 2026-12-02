"""Friend-room preparation, authority, fixed seats and match results."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from api import routes
from api import websocket as ws_api
from game.room_manager import INITIAL_CHIPS


@pytest.fixture
def client():
    routes.room_manager._rooms.clear()
    app = FastAPI()
    app.include_router(routes.router, prefix='/api')
    with TestClient(app) as client:
        yield client
    routes.room_manager._rooms.clear()


def create(client, circles=1):
    response = client.post('/api/rooms', json={'name':'好友桌','player_id':'host','circles':circles})
    assert response.status_code == 201
    return response.json()['id']


def fill(client, rid):
    for seat in (1,2,3):
        assert client.post(f'/api/rooms/{rid}/bots', json={'player_id':'host','seat_index':seat}).status_code == 200


def test_created_room_stays_waiting_with_host_only(client):
    rid=create(client)
    data=client.get(f'/api/rooms/{rid}').json()
    assert data['host_id']=='host' and data['status']=='waiting'
    assert data['settings']=={'circles':1,'starting_score':0,'seat_count':4}
    assert data['occupied_count']==1
    assert data['seats'][0]=={'index':0,'player_id':'host','is_ai':False,'occupied':True,'display_name':'牌友 host'}
    assert routes.room_manager.get_room(rid).game_state is None


def test_start_requires_host_and_four_filled_seats(client):
    rid=create(client)
    assert client.post(f'/api/rooms/{rid}/start',json={'player_id':'guest'}).status_code==403
    assert client.post(f'/api/rooms/{rid}/start').status_code==403
    assert client.post(f'/api/rooms/{rid}/start',json={'player_id':'host'}).status_code==400
    fill(client,rid)
    response=client.post(f'/api/rooms/{rid}/start',json={'player_id':'host'})
    assert response.status_code==200
    actual = [p['id'] for p in response.json()['players']]
    assert set(actual)=={'host','ai_player_1','ai_player_2','ai_player_3'}
    assert actual != ['host','ai_player_1','ai_player_2','ai_player_3']


def test_bot_seats_do_not_shift_human_seats(client):
    rid=create(client)
    client.post(f'/api/rooms/{rid}/bots',json={'player_id':'host','seat_index':1})
    joined=client.post(f'/api/rooms/{rid}/join',json={'player_id':'friend'}).json()
    assert joined['player_idx']==2
    assert client.delete(f'/api/rooms/{rid}/bots/1?player_id=host').status_code==200
    joined=client.post(f'/api/rooms/{rid}/join',json={'player_id':'friend2'}).json()
    assert joined['player_idx']==1
    assert client.post(f'/api/rooms/{rid}/join',json={'player_id':'friend'}).json()['player_idx']==2
    client.post(f'/api/rooms/{rid}/bots',json={'player_id':'host','seat_index':3})
    assert client.post(f'/api/rooms/{rid}/join',json={'player_id':'fifth'}).status_code==409
    for pid in ('friend', 'friend2'):
        assert client.patch(f'/api/rooms/{rid}/ready', json={'player_id':pid,'ready':True}).status_code == 200
    response=client.post(f'/api/rooms/{rid}/start',json={'player_id':'host'})
    actual = [p['id'] for p in response.json()['players']]
    assert set(actual)=={'host','friend2','friend','ai_player_3'}
    assert actual != ['host','friend2','friend','ai_player_3']


@pytest.mark.parametrize('circles',[0,3,9,True,'2'])
def test_invalid_circle_values_rejected(client,circles):
    rid=create(client)
    response=client.patch(f'/api/rooms/{rid}/settings',json={'player_id':'host','circles':circles})
    assert response.status_code in (400,422)
    assert client.get(f'/api/rooms/{rid}').json()['settings']['circles']==1


def test_only_host_can_change_settings_or_bots_and_only_before_start(client):
    rid=create(client)
    assert client.patch(f'/api/rooms/{rid}/settings',json={'player_id':'guest','circles':2}).status_code==403
    assert client.post(f'/api/rooms/{rid}/bots',json={'player_id':'guest','seat_index':1}).status_code==403
    assert client.delete(f'/api/rooms/{rid}/bots/0?player_id=host').status_code==400
    assert client.patch(f'/api/rooms/{rid}/settings',json={'player_id':'host','circles':4}).json()['target_circles']==4
    fill(client,rid)
    assert client.post(f'/api/rooms/{rid}/bots',json={'player_id':'host','seat_index':1}).status_code==400
    client.post(f'/api/rooms/{rid}/start',json={'player_id':'host'})
    assert client.patch(f'/api/rooms/{rid}/settings',json={'player_id':'host','circles':2}).status_code==400
    assert client.delete(f'/api/rooms/{rid}/bots/1?player_id=host').status_code==400


@pytest.mark.asyncio
async def test_circle_boundary_history_and_idempotency(monkeypatch):
    rm=routes.room_manager
    room=rm.create_room('circle','host',1)
    for seat in (1,2,3):rm.add_bot(room.id,'host',seat)
    for hand in range(4):
        gs=rm.start_game(room.id,'host') if hand == 0 else rm.ready_next_round(room.id,'host',room.round_number)
        gs.phase='ended'
        gs.kong_chip_transfers={'host':3,'ai_player_1':-1,'ai_player_2':-1,'ai_player_3':-1}
        await ws_api._handle_game_over(room.id)
        await ws_api._handle_game_over(room.id)
        assert len(room.hand_results)==hand+1
    result=room.results()
    assert room.match_complete and result['completed_circles']==1
    assert next(p for p in result['players'] if p['player_id']=='host')['net_score']==12
    assert sum(p['net_score'] for p in result['players'])==0
    assert sum(result['hands'][0]['chip_changes'].values())==0
    host_seat = next(p for p in result['hands'][0]['seats'] if p['player_id']=='host')
    assert host_seat['delta']==3
    assert host_seat['side_payment']==3
    with pytest.raises(ValueError,match='圈数'):rm.start_game(room.id,'host')
    rm._rooms.clear()


@pytest.mark.asyncio
async def test_dealer_repeat_does_not_complete_circle():
    rm=routes.room_manager
    room=rm.create_room('repeat','host',1)
    for seat in (1,2,3):rm.add_bot(room.id,'host',seat)
    gs=rm.start_game(room.id,'host')
    dealer_id=gs.players[gs.dealer_idx].id
    gs.winner=dealer_id;gs.phase='ended';gs.han_total=1;gs.win_ron=False;gs.win_type='自摸'
    await ws_api._handle_game_over(room.id)
    assert room.dealer_advances==0 and not room.match_complete
    results=room.results()
    dealer_result=next(p for p in results['players'] if p['player_id']==dealer_id)
    assert dealer_result['wins']==1
    assert dealer_result['net_score']==12
    assert sum(p['net_score'] for p in results['players'])==0
    rm._rooms.clear()


def test_results_endpoint_before_and_during_game(client):
    rid=create(client)
    result=client.get(f'/api/rooms/{rid}/results').json()
    assert result['hands']==[] and result['players'][0]['score']==INITIAL_CHIPS
    fill(client,rid)
    client.post(f'/api/rooms/{rid}/start',json={'player_id':'host'})
    result=client.get(f'/api/rooms/{rid}/results').json()
    assert result['status']=='playing' and len(result['players'])==4
    assert all(p['net_score']==0 for p in result['players'])
    assert client.get('/api/rooms/does-not-exist/results').status_code==404
