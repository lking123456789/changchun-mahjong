"""REST API for friend-room preparation and match results."""
from typing import Optional
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, StrictInt, StrictBool
from game.room_manager import RoomManager, INITIAL_CHIPS
from api.network_info import get_network_info

router = APIRouter()
room_manager = RoomManager()


@router.get('/network-info')
def network_info(request: Request, response: Response):
    response.headers['Cache-Control'] = 'no-store'
    return get_network_info(request)


class CreateRoomRequest(BaseModel):
    name: Optional[str] = Field(default=None, max_length=80)
    player_id: Optional[str] = None
    circles: StrictInt = 1
    starting_score: StrictInt = INITIAL_CHIPS
    display_name: Optional[str] = None
    seat_count: StrictInt = 4


class JoinRoomRequest(BaseModel):
    player_id: str


class JoinPlayerRequest(JoinRoomRequest):
    display_name: Optional[str] = None


class PlayerNameRequest(JoinRoomRequest):
    display_name: str


class SettingsRequest(JoinRoomRequest):
    circles: Optional[StrictInt] = None
    starting_score: Optional[StrictInt] = None
    seat_count: Optional[StrictInt] = None


class BotRequest(JoinRoomRequest):
    seat_index: StrictInt


class PreparationReadyRequest(JoinRoomRequest):
    ready: StrictBool


class StartRoomRequest(BaseModel):
    player_id: Optional[str] = None


def api_error(error):
    if isinstance(error, KeyError):
        return HTTPException(status_code=404, detail=str(error))
    if isinstance(error, PermissionError):
        return HTTPException(status_code=403, detail=str(error))
    return HTTPException(status_code=409 if '房间已满' in str(error) else 400, detail=str(error))


@router.get('/rooms')
async def list_rooms():
    from .websocket import _prune_completed_history
    await _prune_completed_history()
    return [room.to_dict() for room in room_manager.get_rooms()]


@router.post('/rooms', status_code=201)
async def create_room(body: CreateRoomRequest = CreateRoomRequest()):
    try:
        return room_manager.create_room(body.name, body.player_id, body.circles, body.starting_score, body.display_name, body.seat_count).to_dict()
    except ValueError as error:
        raise api_error(error)


@router.get('/rooms/{room_id}')
async def room_details(room_id: str):
    try:
        return room_manager.require_room(room_id).to_dict()
    except KeyError as error:
        raise api_error(error)


@router.get('/rooms/{room_id}/results')
async def room_results(room_id: str):
    try:
        return room_manager.require_room(room_id).results()
    except KeyError as error:
        raise api_error(error)


@router.delete('/rooms/{room_id}')
async def delete_room(room_id: str, player_id: str):
    try:
        room_manager.delete_room(room_id, player_id)
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)
    from .websocket import _close_room_connections
    await _close_room_connections(room_id, '房主已删除此房间记录，请返回大厅。')
    return {'deleted': True}


@router.post('/rooms/{room_id}/rematch')
async def rematch_room(room_id: str, body: JoinRoomRequest):
    try:
        return room_manager.rematch_room(room_id, body.player_id).to_dict()
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)


@router.post('/rooms/{room_id}/join')
async def join_room(room_id: str, body: JoinPlayerRequest):
    try:
        room, redirected = room_manager.join_room(room_id, body.player_id, body.display_name)
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)
    return {'room_id': room.id, 'player_idx': room.seats.index(body.player_id),
            'was_redirected': redirected, 'room': room.to_dict()}


@router.patch('/rooms/{room_id}/players/name')
async def update_player_name(room_id: str, body: PlayerNameRequest):
    try:
        room = room_manager.update_player_name(room_id, body.player_id, body.display_name)
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)
    from .websocket import _broadcast_game_state, _broadcast_room_update
    await _broadcast_game_state(room_id)
    await _broadcast_room_update()
    return room.to_dict()


@router.patch('/rooms/{room_id}/settings')
async def update_settings(room_id: str, body: SettingsRequest):
    try:
        return room_manager.update_settings(room_id, **body.model_dump(exclude_unset=True)).to_dict()
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)


@router.patch('/rooms/{room_id}/ready')
async def set_preparation_ready(room_id: str, body: PreparationReadyRequest):
    try:
        return room_manager.set_preparation_ready(room_id, body.player_id, body.ready).to_dict()
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)


@router.post('/rooms/{room_id}/bots')
async def add_bot(room_id: str, body: BotRequest):
    try:
        return room_manager.add_bot(room_id, body.player_id, body.seat_index).to_dict()
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)


@router.delete('/rooms/{room_id}/players/{target_player_id}')
async def kick_player(room_id: str, target_player_id: str, player_id: str):
    try:
        room = room_manager.kick_player(room_id, player_id, target_player_id)
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)
    from .websocket import _kick_connection, _broadcast_room_update
    await _kick_connection(room_id, target_player_id)
    await _broadcast_room_update()
    return room.to_dict()


@router.delete('/rooms/{room_id}/bots/{seat_index}')
async def remove_bot(room_id: str, seat_index: int, player_id: str):
    try:
        return room_manager.remove_bot(room_id, player_id, seat_index).to_dict()
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)


@router.post('/rooms/{room_id}/start')
async def start_game(room_id: str, body: StartRoomRequest = StartRoomRequest()):
    try:
        gs = room_manager.start_game(room_id, body.player_id)
    except (KeyError, ValueError, PermissionError) as error:
        raise api_error(error)
    room = room_manager.get_room(room_id)
    # On later hands the dealer may be a bot before any browser opens the table.
    from .websocket import _continue_game, _broadcast_game_state, _broadcast_room_update
    await _broadcast_game_state(room_id)
    await _broadcast_room_update()
    await _continue_game(room_id)
    return {'room_id': room.id, 'status': room.status, 'room': room.to_dict(),
            'players': [{'index': i, 'id': p.id, 'is_ai': p.is_ai} for i, p in enumerate(gs.players)]}
