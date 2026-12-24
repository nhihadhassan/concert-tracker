"""Whether the taste rules give people sensible albums, tried on made-up listeners.

These use the real music map in backend/data/atlas.json, and no network."""

from datetime import date, timedelta

import pytest

from backend.encore_album_sources import name_key, title_key
from backend.encore_taste import (
    Context,
    Signal,
    after_album,
    atlas,
    balanced,
    feeling,
    learn,
    rank,
)

TODAY = date(2026, 12, 25)
MUSIC = atlas()


def albums(*rows, days=60):
    """("Artist", "Album", score) rows, as reviews."""
    return [
        Signal(artist, "album", TODAY - timedelta(days=days), score, title)
        for artist, title, score in rows
    ]


def show(artist, score=None, days=30):
    kind = "went" if score is None else "show"
    return Signal(artist, kind, TODAY - timedelta(days=days), score, shown=score)


def done(signals):
    return {
        (ref, title_key(signal.title))
        for signal in signals
        if signal.kind == "album"
        for ref in MUSIC.refs(signal.artist)
    }


def ranked(signals, **context):
    taste = learn(signals, TODAY)
    return taste, rank(taste, Context(done=done(signals), **context))


def row(signals, count=6, **context):
    taste, picks = ranked(signals, **context)
    return balanced(picks, taste, count)


def names(picks):
    return [(MUSIC.names[pick.album.artist], pick.album.title) for pick in picks]


def styles(picks):
    return [MUSIC.styles[pick.album.artist] for pick in picks]


# --- The path the plan promised ---


def test_travis_then_college_dropout_then_rodeo():
    seen = [show("Travis Scott", 9.2)]
    first = seen + albums(("Travis Scott", "UTOPIA", 9), days=0)
    travis, ye = MUSIC.find("Travis Scott"), MUSIC.find("Kanye West")

    taste, picks = ranked(first, latest=(travis,))
    after = after_album(picks, taste, travis, feeling(9, []))
    kanye = [pick for pick in picks if pick.album.artist == ye]
    dropout = next(pick for pick in kanye if pick.album.title == "The College Dropout")
    assert len(after) == 3
    assert any(pick.album.artist == ye for pick in after)
    assert "Travis Scott" in dropout.reason

    second = first + albums(("Kanye West", "The College Dropout", 9.4), days=0)
    taste, picks = ranked(second, latest=(ye, travis))
    rodeo = next(pick for pick in picks if pick.album.title == "Rodeo")
    assert rodeo.kind == "meet" and "Kanye West" in rodeo.reason
    own = [pick for pick in picks if pick.album.artist == travis]
    assert own[0] is rodeo
    assert "Rodeo" in [pick.album.title for pick in after_album(picks, taste, ye, "high")]


def test_scoring_the_album_low_changes_direction():
    signals = [show("Travis Scott", 6)] + albums(("Travis Scott", "UTOPIA", 4), days=0)
    travis = MUSIC.find("Travis Scott")
    taste, picks = ranked(signals, latest=(travis,), resting={travis})
    assert travis not in {pick.album.artist for pick in picks}


def test_loving_the_show_but_not_the_album_tries_another_from_that_night():
    signals = [show("Travis Scott", 9.5)] + albums(("Travis Scott", "UTOPIA", 4), days=0)
    travis = MUSIC.find("Travis Scott")
    taste, picks = ranked(
        signals,
        latest=(travis,),
        resting={travis},
        that_night={(travis, title_key("ASTROWORLD"))},
    )
    offered = after_album(picks, taste, travis, feeling(4, []))
    assert names(offered) == [("Travis Scott", "ASTROWORLD")]
    assert offered[0].reason == "You loved Travis Scott live, and they played this one."


# --- Made-up listeners ---

LISTENERS = {
    "rap": [
        show("Travis Scott", 9.2),
        *albums(("Kendrick Lamar", "DAMN.", 9), ("Drake", "Take Care", 8.5)),
    ],
    "rap classics": albums(
        ("Nas", "Illmatic", 10),
        ("The Notorious B.I.G.", "Ready to Die", 9.5),
        ("Wu-Tang Clan", "Enter The Wu-Tang (36 Chambers)", 9),
    ),
    "new rap": [show("Don Toliver", 8.8), show("Yeat", 8.5), show("Playboi Carti")],
    "pop": albums(
        ("Taylor Swift", "1989", 9.5),
        ("Olivia Rodrigo", "SOUR", 9),
        ("Dua Lipa", "Future Nostalgia", 8.5),
    ),
    "pop shows": [show("Sabrina Carpenter", 9.5), show("Billie Eilish", 9.7)],
    "dance pop": albums(("Charli xcx", "BRAT", 9.6), ("Lady Gaga", "The Fame", 9)),
    "classic rock": albums(
        ("Pink Floyd", "The Dark Side of the Moon", 10),
        ("Led Zeppelin", "Led Zeppelin IV", 9.5),
        ("Fleetwood Mac", "Rumours", 9.2),
    ),
    "rock": [show("Foo Fighters", 9), *albums(("Nirvana", "Nevermind", 9.4))],
    "indie": albums(
        ("Arctic Monkeys", "AM", 9),
        ("Tame Impala", "Currents", 9.5),
        ("The Strokes", "Is This It", 9),
    ),
    "sad indie": [show("Phoebe Bridgers", 9.6), *albums(("Bon Iver", "For Emma, Forever Ago", 9))],
    "metal": albums(("Metallica", "Master of Puppets", 9.8), ("Slipknot", "Iowa", 9)),
    "r&b": [show("SZA", 9.5), *albums(("Frank Ocean", "Blonde", 9.8))],
    "soul": albums(("Marvin Gaye", "What's Going On", 9.8), ("Stevie Wonder", "Innervisions", 9.5)),
    "electronic": albums(
        ("Daft Punk", "Discovery", 9.8), ("The Chemical Brothers", "Dig Your Own Hole", 9)
    ),
    "festival": [show("Fred again..", 9.4), show("Skrillex", 9), show("Four Tet")],
    "k-pop": [show("BLACKPINK", 9), Signal("BTS", "pick"), Signal("TWICE", "pick")],
    "k-pop groups": [show("Stray Kids", 9.8), show("ENHYPEN", 9)],
    "country": [show("Zach Bryan", 9.4), *albums(("Chris Stapleton", "Traveller", 9))],
    "latin": [show("Bad Bunny", 9.7), *albums(("ROSALÍA", "MOTOMAMI", 9.1))],
    "folk": albums(("Joni Mitchell", "Blue", 9.8), ("Bob Dylan", "Blood on the Tracks", 9)),
    "jazz": albums(("Miles Davis", "Kind of Blue", 9.8), ("John Coltrane", "Blue Train", 9)),
    "a bit of everything": [
        show("Radiohead", 9.5),
        *albums(("Kendrick Lamar", "To Pimp a Butterfly", 9.8), ("Beyoncé", "Lemonade", 9)),
    ],
    "picks only": [Signal(name, "pick") for name in ("Tyler, The Creator", "Frank Ocean", "SZA")],
}
CLOSE = {
    "rap": {"rap", "rnb"},
    "rnb": {"rnb", "rap", "pop"},
    "pop": {"pop", "indie", "rnb", "folk"},
    "rock": {"rock", "indie", "metal", "folk"},
    "indie": {"indie", "rock", "folk", "pop", "electronic"},
    "metal": {"metal", "rock", "indie"},
    "electronic": {"electronic", "indie", "pop"},
    "kpop": {"kpop", "pop"},
    "country": {"country", "folk", "rock"},
    "latin": {"latin", "pop", "rap", "world"},
    "folk": {"folk", "indie", "rock", "country", "pop"},
    "jazz": {"jazz", "rnb"},
}


@pytest.mark.parametrize("listener", LISTENERS)
def test_every_listener_gets_a_sensible_row(listener):
    signals = LISTENERS[listener]
    picks = row(signals)
    found = names(picks)
    assert len(picks) == 6, found
    assert len({pick.album.artist for pick in picks}) == 6, "one album per artist"
    kinds = styles(picks)
    liked = {
        MUSIC.styles[ref] for s in signals for ref in MUSIC.refs(s.artist) if isinstance(ref, int)
    }
    fits = set().union(*(CLOSE.get(style, {style}) for style in liked))
    assert sum(style in fits for style in kinds) >= 5, list(zip(found, kinds))
    assert max(kinds.count(style) for style in kinds) <= 3 or len(liked) == 1
    given = done(signals)
    for pick in picks:
        assert (pick.album.artist, pick.album.key) not in given
        assert pick.reason and "None" not in pick.reason
        assert ("{score}" in pick.reason) == (pick.score is not None)


@pytest.mark.parametrize("listener", LISTENERS)
def test_every_reason_is_true(listener):
    """A reason may only name artists and albums that are really part of the story."""
    signals = LISTENERS[listener]
    taste, picks = ranked(signals)
    liked = {liking.name for liking in taste.artists.values()}
    for pick in picks[:40]:
        name = MUSIC.names[pick.album.artist]
        if "made music together" in pick.reason:
            other = pick.linked
            assert MUSIC.credits[other].get(pick.album.artist, 0) >= 0.5
        if pick.kind == "meet":
            assert pick.linked in {guest for guest, _, _ in pick.album.guests}
        assert name in pick.reason or any(artist in pick.reason for artist in liked), pick.reason


# --- Finding an album they are known to love ---

FAVOURITES = [
    [
        ("Kendrick Lamar", "good kid, m.A.A.d city"),
        ("Kanye West", "Graduation"),
        ("J. Cole", "2014 Forest Hills Drive"),
        ("Drake", "Take Care"),
        ("Travis Scott", "ASTROWORLD"),
    ],
    [
        ("Radiohead", "In Rainbows"),
        ("The Strokes", "Is This It"),
        ("Arcade Fire", "Funeral"),
        ("Interpol", "Turn On the Bright Lights"),
        ("LCD Soundsystem", "Sound of Silver"),
    ],
    [
        ("Taylor Swift", "folklore"),
        ("Lorde", "Melodrama"),
        ("Lana Del Rey", "Born to Die"),
        ("Olivia Rodrigo", "GUTS"),
        ("Billie Eilish", "HIT ME HARD AND SOFT"),
    ],
    [
        ("Metallica", "Master of Puppets"),
        ("Iron Maiden", "The Number of the Beast"),
        ("Black Sabbath", "Paranoid"),
        ("Slayer", "Reign In Blood"),
        ("Megadeth", "Rust in Peace"),
    ],
    [
        ("Frank Ocean", "Blonde"),
        ("SZA", "Ctrl"),
        ("The Weeknd", "After Hours"),
        ("Daniel Caesar", "Freudian"),
        ("Solange", "A Seat at the Table"),
    ],
    [
        ("Daft Punk", "Discovery"),
        ("Justice", "Cross"),
        ("Disclosure", "Settle"),
        ("The Chemical Brothers", "Dig Your Own Hole"),
        ("The Prodigy", "The Fat of the Land"),
    ],
    [
        ("The Beatles", "Abbey Road"),
        ("The Rolling Stones", "Let It Bleed"),
        ("Pink Floyd", "Wish You Were Here"),
        ("Led Zeppelin", "Led Zeppelin IV"),
        ("The Who", "Who's Next"),
    ],
    [
        ("Bob Dylan", "Blonde on Blonde"),
        ("Joni Mitchell", "Blue"),
        ("Neil Young", "Harvest"),
        ("Nick Drake", "Pink Moon"),
        ("Simon & Garfunkel", "Bridge Over Troubled Water"),
    ],
]


def test_it_finds_a_hidden_favourite_far_more_often_than_popularity_does():
    popular = sorted(
        (album for own in MUSIC.albums for album in own),
        key=lambda album: -MUSIC.reach[album.artist] * album.weight,
    )
    tries = found = guessed = 0
    for listener in FAVOURITES:
        for hidden in listener:
            rest = albums(
                *((artist, title, 9) for artist, title in listener if (artist, title) != hidden)
            )
            artist = MUSIC.find(hidden[0])
            if artist is None:
                continue
            tries += 1
            _, picks = ranked(rest)
            order = list(dict.fromkeys(pick.album.artist for pick in picks))
            found += artist in order[:20]
            rest_artists = {MUSIC.find(signal.artist) for signal in rest}
            top = [a.artist for a in popular if a.artist not in rest_artists]
            guessed += artist in list(dict.fromkeys(top))[:20]
    print(f"found {found}, popularity {guessed}, of {tries}")
    assert tries >= 35
    assert found >= tries * 0.6
    assert found >= guessed * 2


# --- Difficult cases ---


def test_collections_are_not_a_place_to_start():
    titles = {album.title for own in MUSIC.albums for album in own}
    assert not titles & {"Hits", "Super Hits", "The Definitive Rod Stewart", "Digital Box Set"}
    assert "Songs In The Key Of Life" in titles


def test_no_reviews_at_all_gives_nothing_rather_than_filler():
    assert row([]) == []


def test_all_tens_and_all_threes():
    everything = [("Drake", "Take Care"), ("Radiohead", "OK Computer"), ("Adele", "21")]
    assert len(row(albums(*((a, t, 10) for a, t in everything)))) == 6
    assert row(albums(*((a, t, 3) for a, t in everything))) == []


def test_one_score_is_treated_with_caution():
    once = learn([show("Travis Scott", 9)], TODAY).artists[MUSIC.find("Travis Scott")].value
    often = [show("Travis Scott", 9)] * 4
    assert once < learn(often, TODAY).artists[MUSIC.find("Travis Scott")].value


def test_a_score_counts_half_as_much_after_three_years():
    def value(days):
        signals = [show("Drake", 9, days=days), *albums(("Adele", "21", 5), days=0)]
        return learn(signals, TODAY).artists[MUSIC.find("Drake")].value

    assert value(0) > value(3 * 365) > value(9 * 365) > 0


def test_their_own_average_matters():
    kind = learn(
        albums(*((a, "x", 9) for a in ("Drake", "Adele", "Radiohead", "SZA", "Nas"))), TODAY
    )
    harsh = [("Drake", "x", 7.5), *((a, "x", 4) for a in ("Adele", "Radiohead", "SZA", "Nas"))]
    fussy = learn(albums(*harsh), TODAY)
    drake = MUSIC.find("Drake")
    assert fussy.artists[drake].value > 0.2
    assert kind.artists[drake].value > 0.2
    assert feeling(7.5, [4, 4, 4, 5]) == "high"
    assert feeling(7.5, [9, 9, 9.5, 9]) == "middling"
    assert feeling(4, [8, 8]) == "low"


def test_real_scores_take_over_from_sign_up_picks():
    pick = [Signal("Drake", "pick")]
    alone = learn(pick, TODAY).artists[MUSIC.find("Drake")].value
    many = pick + albums(*((f"Someone {n}", "x", 8) for n in range(12)))
    assert learn(many, TODAY).artists[MUSIC.find("Drake")].value < alone


def test_not_for_me_lowers_the_artist():
    before = learn([show("Drake", 8)], TODAY).artists[MUSIC.find("Drake")].value
    after = learn([show("Drake", 8), Signal("Drake", "dismissed", TODAY)], TODAY)
    assert after.artists[MUSIC.find("Drake")].value < before


def test_hidden_known_and_overshown_albums():
    signals = LISTENERS["rap"]
    drake = MUSIC.find("Drake")
    _, picks = ranked(signals)
    assert drake in {pick.album.artist for pick in picks}
    _, picks = ranked(signals, hidden={drake})
    assert drake not in {pick.album.artist for pick in picks}
    top = row(signals)[0].album.id
    assert top not in [pick.album.id for pick in row(signals, skipped={top})]
    assert row(signals, shown={top: 9})[0].album.id != top


def test_people_with_the_same_name_as_a_word_are_not_mixed_up():
    assert MUSIC.names[MUSIC.find("Dave")] == "Dave"
    assert MUSIC.find("Player Dave") != MUSIC.find("Dave")
    assert MUSIC.names[MUSIC.refs("Tyler, The Creator")[0]] == "Tyler, The Creator"
    both = [MUSIC.names[ref] for ref in MUSIC.refs("Kendrick Lamar & SZA")]
    assert both == ["Kendrick Lamar", "SZA"]


def test_an_artist_nobody_has_heard_of_brings_in_nobody_new():
    unknown = [show("My Cousin's Band", 10)]
    assert row(unknown) == []
    # Their score still moves the person's own average, so an artist's album may differ.
    with_them, without = row(LISTENERS["rap"] + unknown), row(LISTENERS["rap"])
    assert {pick.album.artist for pick in with_them} == {pick.album.artist for pick in without}


# --- Listening history ---


def plays(artist, count, days=5):
    return Signal(artist, "listening", TODAY - timedelta(days=days), plays=count)


def test_listening_helps_but_never_outweighs_scores():
    travis = MUSIC.find("Travis Scott")
    scored = albums(
        ("Travis Scott", "UTOPIA", 5), ("Travis Scott", "Rodeo", 5), ("Drake", "Views", 9)
    )
    low = learn(scored, TODAY).artists[travis].value
    boosted = learn([*scored, plays("Travis Scott", 5000)], TODAY).artists[travis].value
    assert low < boosted
    assert boosted - low <= 0.3
    assert boosted < learn(scored, TODAY).artists[MUSIC.find("Drake")].value


def test_listening_finds_what_reviews_alone_do_not():
    reviews = albums(("Drake", "Take Care", 9))
    heard = [plays("Radiohead", 900), plays("Tame Impala", 700), plays("The Strokes", 500)]
    assert set(styles(row(reviews))) <= {"rap", "rnb", "pop"} | {styles(row(reviews))[-1]}
    assert {"indie", "rock"} & set(styles(row(reviews + heard)))


def test_an_album_played_often_but_never_scored():
    radiohead = MUSIC.find("Radiohead")
    picks = row(
        [plays("Radiohead", 900)], plays={(radiohead, title_key("In Rainbows")): (140, TODAY)}
    )
    pick = next(pick for pick in picks if pick.album.artist == radiohead)
    assert pick.album.title == "In Rainbows"
    assert pick.reason == "You’ve played songs from it 140 times and never scored it."


# --- The map itself ---


def test_the_map_is_complete_enough():
    assert len(MUSIC.names) >= 1500
    assert sum(bool(own) for own in MUSIC.albums) >= len(MUSIC.names) * 0.95
    assert len(MUSIC.classics) >= 300
    assert set(MUSIC.classics) <= set(MUSIC.by_id)
    assert len({name_key(name) for name in MUSIC.names}) >= len(MUSIC.names) * 0.99
