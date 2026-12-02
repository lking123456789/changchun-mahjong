"""Meld call direction is recorded when the operation actually succeeds."""
from game.game_state import GameState


def game():
    state = GameState('metadata', ['a', 'b', 'c', 'd'])
    state.wall = ['BAMBOO_8'] * 40
    state.phase = 'discarding'
    for player in state.players:
        player.hand = ['BAMBOO_2', 'CHARACTERS_5', 'CIRCLES_8']
    return state


def pass_remaining(state):
    for idx in list(state._pending_claims):
        if state.phase == 'claiming' and idx not in state._skipped_claims:
            state.skip_claim(idx)


def make_pung(state, discarder=3, caller=0, tile='EAST'):
    state.current_turn = discarder
    state.phase = 'discarding'
    state.players[discarder].hand = [tile]
    state.players[caller].hand = [tile, tile, 'CIRCLES_2']
    state.discard_tile(discarder, tile)
    state.claim_pung(caller)
    pass_remaining(state)


def test_pung_records_real_source_for_all_recipient_views():
    state = game()
    make_pung(state)
    expected = {'kind': 'pung', 'from_player': 3, 'called_tile': 'EAST'}
    assert state.players[0].meld_sources == [expected]
    assert state.to_dict(2)['players'][0]['meld_sources'] == [expected]


def test_chow_keeps_claimed_tile_even_when_sorted_into_middle():
    state = game()
    state.current_turn = 3
    state.players[3].hand = ['CIRCLES_2']
    state.players[0].hand = ['CIRCLES_1', 'CIRCLES_3', 'RED']
    state.discard_tile(3, 'CIRCLES_2')
    state.claim_chow(0, ['CIRCLES_1', 'CIRCLES_3'])
    pass_remaining(state)
    assert state.players[0].meld_sources == [
        {'kind': 'chow', 'from_player': 3, 'called_tile': 'CIRCLES_2'}
    ]


def test_claimed_kong_records_source():
    state = game()
    state.current_turn = 2
    state.players[2].hand = ['EAST']
    state.players[0].hand = ['EAST'] * 3 + ['RED']
    state.discard_tile(2, 'EAST')
    state.claim_kong(0, 'EAST')
    pass_remaining(state)
    assert state.players[0].meld_sources == [
        {'kind': 'open_kong', 'from_player': 2, 'called_tile': 'EAST'}
    ]


def test_added_kong_preserves_pung_source_only_after_claim_window():
    state = game()
    make_pung(state, 1, 0)
    state.players[0].hand = ['EAST', 'RED']
    state.last_drawn_tile = 'EAST'
    state.claim_kong(0, 'EAST')
    assert state.players[0].meld_sources[0]['kind'] == 'pung'
    assert len(state.players[0].melds[0]) == 3
    pass_remaining(state)
    assert state.players[0].meld_sources[0] == {
        'kind': 'added_kong', 'from_player': 1, 'called_tile': 'EAST'
    }
    assert len(state.players[0].melds[0]) == 4


def test_robbed_added_kong_does_not_change_pung_metadata():
    state = game()
    make_pung(state, 3, 0, 'RED')
    state.players[0].hand = ['RED', 'CIRCLES_2']
    state.last_drawn_tile = 'RED'
    state.players[1].hand = (
        ['BAMBOO_1'] * 3 + ['CIRCLES_2', 'CIRCLES_3', 'CIRCLES_4']
        + ['CHARACTERS_5', 'CHARACTERS_6', 'CHARACTERS_7']
        + ['BAMBOO_7', 'BAMBOO_8', 'BAMBOO_9'] + ['RED']
    )
    state.claim_kong(0, 'RED')
    state.declare_win(1)
    pass_remaining(state)
    assert state.winner == 'b'
    assert state.players[0].meld_sources == [
        {'kind': 'pung', 'from_player': 3, 'called_tile': 'RED'}
    ]


def test_hidden_kong_source_does_not_leak_face():
    state = game()
    state.players[0].hand = ['WHITE'] * 4 + ['RED']
    state.last_drawn_tile = 'WHITE'
    state.claim_kong(0, 'WHITE')
    metadata = {'kind': 'concealed_kong', 'from_player': None, 'called_tile': None}
    for viewer in (1, 2, 3, None):
        player = state.to_dict(viewer)['players'][0]
        assert player['melds'] == [[None] * 4]
        assert player['meld_sources'] == [metadata]
    assert state.to_dict(0)['players'][0]['melds'] == [['WHITE'] * 4]
    state.phase = 'ended'
    assert state.to_dict(1)['players'][0]['melds'] == [['WHITE'] * 4]


def test_manual_legacy_melds_receive_no_invented_source():
    state = game()
    state.players[0].melds = [['EAST'] * 3]
    assert state.to_dict(0)['players'][0]['meld_sources'] == [None]
    state.players[0].hand = ['WHITE'] * 4 + ['RED']
    state.last_drawn_tile = 'WHITE'
    state.claim_kong(0, 'WHITE')
    assert state.players[0].meld_sources[0] is None
    assert state.players[0].meld_sources[1]['kind'] == 'concealed_kong'


def test_snapshot_metadata_is_a_copy():
    state = game()
    make_pung(state)
    view = state.to_dict(0)
    view['players'][0]['meld_sources'][0]['from_player'] = 2
    assert state.players[0].meld_sources[0]['from_player'] == 3
