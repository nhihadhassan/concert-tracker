"""Aura totals, and who may like, comment on or share a post."""

from tests.test_accounts_friends_postgres import (  # noqa: F401 (fixtures)
    PREVIEW,
    accepted_friendship,
    commercial_lab,
    signed_lab,
)


def test_aura_counts_each_reaction_once_and_only_from_people_who_can_see_it(
    commercial_lab,  # noqa: F811
):
    lab = commercial_lab
    owner, partner, visitor = (lab.headers[key] for key in ("owner", "partner", "visitor"))
    accepted_friendship(lab, "partner", "visitor")

    def total(headers):
        return lab.client.get(f"{PREVIEW}/aura", headers=headers).json()["total"]

    album = lab.client.get("/v1/albums", headers=partner).json()["albums"][0]
    lab.db.execute(
        "update public.album_reviews set status = 'published', overall_score = 8 where id = %s",
        (album["reviews"][0]["id"],),
    )
    share = lab.client.put(
        f"{PREVIEW}/albums/{album['id']}/activity",
        headers=partner,
        json={"audience": "friends", "share_rating": True},
    )
    assert share.status_code == 200, share.text
    post = f"{PREVIEW}/activity/{share.json()['id']}"
    author, friend = total(partner), total(visitor)

    # A stranger can neither see the post nor earn from it.
    assert lab.client.put(f"{post}/like?liked=true", headers=owner).status_code == 404
    assert lab.client.get(f"{post}/comments", headers=owner).status_code == 404

    # Your own reactions are worth nothing.
    assert lab.client.put(f"{post}/like?liked=true", headers=partner).status_code == 200
    assert total(partner) == author

    # Repeating a like, comment or share does not earn again.
    for _ in range(2):
        assert lab.client.put(f"{post}/like?liked=true", headers=visitor).status_code == 200
        assert lab.client.put(f"{post}/share", headers=visitor).status_code == 200
        sent = lab.client.post(f"{post}/comments", headers=visitor, json={"body": " Great one "})
        assert sent.status_code == 200, sent.text
    assert (total(partner), total(visitor)) == (author + 3, friend + 3)
    detail = lab.client.get(post, headers=visitor).json()
    assert (detail["like_count"], detail["comment_count"], detail["liked"]) == (2, 2, True)

    # Taking them back takes the Aura back.
    lab.client.put(f"{post}/like?liked=false", headers=visitor)
    comments = lab.client.get(f"{post}/comments", headers=partner).json()
    assert [(c["body"], c["can_delete"]) for c in comments] == [("Great one", True)] * 2
    for comment in comments:
        assert (
            lab.client.delete(f"{PREVIEW}/comments/{comment['id']}", headers=owner).status_code
            == 404
        )
        assert (
            lab.client.delete(f"{PREVIEW}/comments/{comment['id']}", headers=partner).status_code
            == 200
        )
    assert (total(partner), total(visitor)) == (author + 1, friend + 1)


def test_invites_and_reviews_are_worth_their_points(commercial_lab):  # noqa: F811
    lab = commercial_lab

    def parts():
        body = lab.client.get(f"{PREVIEW}/aura", headers=lab.headers["partner"]).json()
        assert body["total"] == sum(row["count"] * row["each"] for row in body["breakdown"])
        return {row["kind"]: (row["count"], row["each"]) for row in body["breakdown"]}

    before = parts()
    assert before["invites"] == (0, 25)
    assert before["reviews"][1] == 5 and before["reviews"][0] > 0

    # An invite counts only once the person has actually signed in.
    link = lab.db.execute(
        """insert into public.encore_invite_links (token_hash, created_by, display_name)
           values (repeat('a', 64), %s, 'Friend') returning id""",
        (lab.subjects["partner"],),
    ).fetchone()[0]
    assert parts()["invites"] == (0, 25)
    lab.db.execute(
        "update public.encore_invite_links set member_id = %s where id = %s",
        (lab.subjects["visitor"], link),
    )
    assert parts()["invites"] == (1, 25)
