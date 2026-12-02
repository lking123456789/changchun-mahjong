"""Existing concealed tiles remain usable after laying an egg."""
from collections import Counter
import pytest
from game.game_state import GameState
from game.changchun import FirstEggOpportunity
from types import SimpleNamespace
from unittest.mock import AsyncMock
from api import websocket as api


def table():
    game = GameState('held-egg', list('abcd'))
    hand = ['EAST', 'SOUTH', 'WEST', 'NORTH', 'NORTH', 'RED', 'GREEN', 'WHITE',
            'BAMBOO_1', 'BAMBOO_2', 'CHARACTERS_3', 'CIRCLES_4', 'CIRCLES_5', 'CIRCLES_6']
    for tile in hand:
        game.wall.remove(tile)
    game.players[0].hand = hand
    for player in game.players[1:]:
        player.hand = [game.wall.pop(0) for _ in range(13)]
    game.current_turn = 0
    game.phase = 'discarding'
    game.last_drawn_tile = 'CIRCLES_6'
    game.players[0].egg_opportunity.drawn()
    return game


def physical(game):
    count = Counter(game.wall + game.treasure.revealed_tiles)
    for player in game.players:
        count.update(player.hand)
        for group in player.melds + [egg['tiles'] for egg in player.eggs]:
            count.update(group)
    for pile in game.discards:
        count.update(pile)
    if game._pending_extension:
        count.update([game._pending_extension['tile']])
    return count


def pass_all(game):
    for seat in list(game._pending_claims):
        if game.phase == 'claiming':
            game.skip_claim(seat)


def lay_wind(game):
    game.lay_egg(0, 'wind', ['EAST', 'SOUTH', 'WEST'])


def test_finish_initial_groups_before_supplementing_and_reject_bypass():
    game = table()
    lay_wind(game)
    assert game.egg_options(0)
    assert {'lay_egg', 'finish_eggs'} <= set(game.get_available_actions(0))
    assert 'supplement_egg' not in game.get_available_actions(0)
    assert game.supplement_options(0) == []
    before = game.to_dict(0)
    with pytest.raises(ValueError): game.supplement_egg(0, 0, 'NORTH')
    assert game.to_dict(0) == before
    assert not game.players[0].egg_opportunity.closed
    game.lay_egg(0, 'dragon', ['RED', 'GREEN', 'WHITE'])
    assert game.egg_options(0) == []
    assert 'supplement_egg' in game.get_available_actions(0)
    with pytest.raises(ValueError): game.supplement_egg(0, 0, 'RED')
    assert not game.players[0].egg_opportunity.closed
    game.supplement_egg(0, 0, 'NORTH')
    assert game.players[0].egg_opportunity.closed


def test_player_can_stop_choosing_groups_without_laying_every_possible_group():
    game = table()
    lay_wind(game)
    hand = list(game.players[0].hand)
    game.finish_eggs(0)
    assert game.players[0].hand == hand
    assert game.egg_options(0) == []
    assert {'lay_egg', 'finish_eggs'}.isdisjoint(game.get_available_actions(0))
    assert 'supplement_egg' in game.get_available_actions(0)
    with pytest.raises(ValueError): game.lay_egg(0, 'dragon', ['RED', 'GREEN', 'WHITE'])


def test_tail_replacement_cannot_reopen_initial_egg_selection():
    game = table(); player = game.players[0]
    # Keep physical tiles conserved while putting the future dragon-completing
    # white tile at the wall tail. Neither initial eggs nor supplements fabricate it.
    for tile in ['BAMBOO_1', 'WHITE']:
        player.hand.remove(tile)
        middle = next(t for t in game.wall if t.split('_')[-1] in {'2','3','4','5','6','7','8'})
        game.wall.remove(middle); player.hand.append(middle); game.wall.append(tile)
    original = physical(game)
    lay_wind(game)
    assert game.egg_options(0) == []
    game.supplement_egg(0, 0, 'NORTH')
    assert player.egg_opportunity.closed
    pass_all(game)
    assert game.last_drawn_tile == 'WHITE'
    assert all(tile in player.hand for tile in ['RED', 'GREEN', 'WHITE'])
    assert game.egg_options(0) == []
    assert 'lay_egg' not in game.get_available_actions(0)
    assert physical(game) == original


def test_claimed_supplement_does_not_restore_initial_egg_window():
    game = table(); player = game.players[0]
    lay_wind(game); game.lay_egg(0, 'dragon', ['RED', 'GREEN', 'WHITE'])
    assert not player.egg_opportunity.closed and not game.egg_options(0)
    game.players[1].hand = ['NORTH', 'NORTH', 'CIRCLES_7', 'CHARACTERS_8']
    game.supplement_egg(0, 0, 'NORTH')
    game.claim_pung(1); pass_all(game)
    assert game.current_turn == 1 and player.egg_opportunity.closed
    game.current_turn = 0; game.phase = 'discarding'
    assert game.egg_options(0) == []


def test_laying_the_drawn_tile_does_not_hide_existing_supplements():
    game = table()
    game.last_drawn_tile = 'EAST'
    lay_wind(game)
    game.finish_eggs(0)
    assert 'EAST' not in game.players[0].hand
    assert game.supplement_options(0) == [
        {'egg_index': 0, 'tile': 'NORTH'}, {'egg_index': 0, 'tile': 'BAMBOO_1'}]
    assert 'supplement_egg' in game.get_available_actions(0)
    assert game.to_dict(0)['supplement_options'] == game.supplement_options(0)
    assert not game.to_dict(1)['supplement_options']


def test_multiple_existing_copies_supplement_one_at_a_time_and_draw_once_each():
    game = table()
    original = physical(game)
    lay_wind(game)
    game.finish_eggs(0)
    for expected_length in (4, 5):
        before_hand, before_wall = len(game.players[0].hand), len(game.wall)
        before_paid = game.kong_chip_transfers['a']
        game.supplement_egg(0, 0, 'NORTH')
        assert physical(game) == original
        assert game.kong_chip_transfers['a'] == before_paid
        pass_all(game)
        assert game.phase == 'discarding' and game.current_turn == 0
        assert len(game.players[0].hand) == before_hand
        assert len(game.wall) == before_wall - 1
        assert len(game.players[0].eggs[0]['tiles']) == expected_length
        assert game.kong_chip_transfers['a'] == before_paid + 3
        assert physical(game) == original
    assert sum(game.kong_chip_transfers.values()) == 0


def test_wildcard_uses_the_selected_egg_instead_of_the_first_eligible_group():
    game = table()
    lay_wind(game)
    game.lay_egg(0, 'dragon', ['RED', 'GREEN', 'WHITE'])
    assert {'egg_index': 0, 'tile': 'BAMBOO_1'} in game.supplement_options(0)
    assert {'egg_index': 1, 'tile': 'BAMBOO_1'} in game.supplement_options(0)
    game.supplement_egg(0, 1, 'BAMBOO_1')
    pass_all(game)
    assert len(game.players[0].eggs[0]['tiles']) == 3
    assert game.players[0].eggs[1]['tiles'][-1] == 'BAMBOO_1'


def test_ready_still_forbids_supplementing_locked_hand_tiles():
    game = table()
    lay_wind(game)
    game.finish_eggs(0)
    game.players[0].declared_ready = True
    assert not game.supplement_options(0)
    before = physical(game)
    with pytest.raises(ValueError):
        game.supplement_egg(0, 0, 'NORTH')
    assert physical(game) == before and game.phase == 'discarding'
    game.last_drawn_tile = 'BAMBOO_1'
    assert game.supplement_options(0) == [{'egg_index': 0, 'tile': 'BAMBOO_1'}]


@pytest.mark.parametrize('seat,index,tile', [(1, 0, 'NORTH'), (0, True, 'NORTH'),
    (0, 2, 'NORTH'), (0, 0, 'CIRCLES_6'), (0, 0, 'EAST'), (0, 0, ['NORTH'])])
def test_invalid_candidate_cannot_remove_cards_or_charge(seat, index, tile):
    game = table()
    lay_wind(game)
    game.finish_eggs(0)
    before = game.to_dict(0)
    with pytest.raises(ValueError):
        game.supplement_egg(seat, index, tile)
    assert game.to_dict(0) == before


def test_predraw_egg_keeps_normal_draw_then_allows_existing_supplement():
    game = table()
    game.wall.append(game.players[0].hand.pop())
    game.phase = 'drawing'
    game.last_drawn_tile = None
    game.players[0].egg_opportunity = FirstEggOpportunity()
    game.players[0].egg_opportunity.skipped_by_pung()
    lay_wind(game)
    assert not game.supplement_options(0)
    before = len(game.wall)
    game.finish_eggs(0)
    game.draw_tile(0)
    assert len(game.wall) == before - 1
    assert {'egg_index': 0, 'tile': 'NORTH'} in game.supplement_options(0)
    game.supplement_egg(0, 0, 'NORTH')
    pass_all(game)
    assert len(game.wall) == before - 2
    assert len(game.players[0].hand) == 11


def test_final_round_still_forbids_supplement():
    game = table()
    lay_wind(game)
    game.final_round = True
    assert not game.supplement_options(0)
    with pytest.raises(ValueError):
        game.supplement_egg(0, 0, 'NORTH')


@pytest.mark.asyncio
@pytest.mark.parametrize('tile', ['NORTH', [], {}, 1, None, 'CIRCLES_6'])
async def test_websocket_uses_selected_tile_and_rejects_invalid_payload(monkeypatch, tile):
    game = table()
    lay_wind(game)
    game.finish_eggs(0)
    socket = SimpleNamespace(send_json=AsyncMock())
    room = SimpleNamespace(id=game.room_id, game_state=game, status='playing')
    monkeypatch.setattr(api, 'room_manager', SimpleNamespace(get_room=lambda _: room))
    broadcast = AsyncMock()
    monkeypatch.setattr(api, '_broadcast_game_state', broadcast)
    monkeypatch.setattr(api, '_continue_game', AsyncMock())
    before = game.to_dict(0)
    await api._handle_message(game.room_id, 'a', socket,
                              {'type': 'supplement_egg', 'egg_index': 0, 'tile': tile})
    if tile == 'NORTH':
        assert game.phase == 'claiming'
        assert game._pending_extension['tile'] == 'NORTH'
        assert game.players[0].hand.count('NORTH') == 1
        broadcast.assert_awaited_once()
        socket.send_json.assert_not_awaited()
    else:
        assert game.to_dict(0) == before
        assert socket.send_json.await_args.args[0]['type'] == 'error'
        broadcast.assert_not_awaited()
