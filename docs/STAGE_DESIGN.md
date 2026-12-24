# Encore Stage design guide

Stage is the approved default Concerts page, with Classic retained as an alternative. This guide records
the design implemented in September 2026 and the constraints for extending it. Component code
is the authority for exact current values; update this guide when the design intentionally changes.

## Product decision

The user selected Stage as the default after trying both designs. `/`, the logo, and the
Concerts tab open Stage. Keep `/?view=stage` working as a compatible alias and retain Classic
at `/?view=classic`. Both render the same library and use the same concert workflows.

Stage details use `/?concert=<id>`; existing `&view=stage` links also work. Classic details
include `&view=classic`. Closing returns to the originating view. Keep direct loads, browser
back/forward, and modified link clicks working. Stage's canonical is `/`; Classic has its own
canonical and `noindex` metadata. Metadata is not access control.

The numbered **Stage 0–10 migration phases** elsewhere in the documentation are unrelated to
this visual mode. Early standalone HTML concepts are references, not application source.

## The look to preserve

Make the concert artwork, artist name, and light the composition. The opening should feel like
a stage filling the screen, followed by an archive of posters. The user explicitly preferred
bold motion and lighting over a modest rearrangement of ordinary dashboard cards.

| Element | Design rule |
| --- | --- |
| Canvas | Nearly black (`#090a0d`) with locally scoped dark surfaces, even when Classic uses its light theme. |
| Typography | Barlow Condensed Black, weight 900, for Stage display type. Huge artist names, tight line heights, and selective outlined type. Keep existing body and data fonts. |
| Text | Warm cream (`#f5eee7`), readable muted text, visible warm focus rings. Effects stay behind information. |
| Colour | Default hot orange (`#ff7149`); year palettes also use violet, teal, gold, and rose. Poster glow comes from that poster's artwork. |
| Depth | Layer blurred artwork, gradients, haze, light beams, typography, and a cream ticket. Use perspective and restrained spring tilt for depth. |
| Header | Centered Encore wordmark with a simple E symbol; centered navigation beneath. Near-black canvas, cream text, warm active tab surface, compact actions. The shared header keeps these colours in either app theme. |
| Archive | Large 4:5 posters; three columns on desktop and two on small screens. No decorative numbering. The default 100-point scale uses standalone condensed numerals and a short accent underline. When the member chooses another display scale, include its unit. Unrated shows retain a separate status label. |
| Restraint | Concentrate drama in the stage, artwork, and transitions. Keep filters, editing, and navigation predictable. Avoid adding decorative cards, badges, or captions everywhere. |

The current dimensional treatment uses CSS perspective and Motion springs. It does not require
a WebGL engine, video background, canvas renderer, or a second animation library.

## Copy

Use short labels such as **Classic view**, **Replay**, **All years**, **Venue**, and **Seat**.
Write empty states as a fact plus a useful action: “No matching shows.” / “Try another year or
clear a filter.” Missing ticket metadata is “Not added.”

Avoid filler such as “Your unforgettable journey through sound,” “Every moment tells a story,”
or captions explaining that an element is immersive or cinematic. Do not add marketing text to
fill empty space. Artist names and actual show information provide the content.

## Feature contract

| Feature | Required behavior |
| --- | --- |
| Opening stage | Use the existing featured-concert selector and the personal library. Show the next eligible concert, falling back to the latest attended show. Keep huge type, drifting artwork/haze, moving spotlights, and the foreground ticket. With no concerts at all, show only the blank ticket (it opens Add concert) plus links to discovery and CSV import; leave out search, filters, Replay, and the archive until there is something in them. |
| Poster hover | Spring tilt, artwork zoom/saturation, blurred colour spill, and one quick light sweep. Keyboard focus also reveals the treatment. Information must not depend on hover; touch remains fully usable. |
| Show entrance | Expand the selected artwork through a shared view transition where supported, then reveal detail layers with a brief warm flare. Reuse the existing details and actions. Unsupported browsers get a working dialog with the normal entrance fallback. |
| Concert strip | Repeat real artists and dates in a continuous desktop ribbon that pauses on hover. Use a static, horizontally scrollable strip on phones, with motion paused, and during keyboard navigation. Keep the focused concert visible. Any visible entry, including a repeated desktop entry, opens its concert. |
| Replay | Show the current member's attended shows for the selected year, chronologically. Opening is silent and does not start playback. Provide Play/Pause, previous/next, sound, and close. Keep zero ratings visible. Disable launch when there are no eligible shows. |
| Confirm attendance | Show the current member’s past planned concerts still marked Want to Go, newest first across all years. Open the existing editor with Attended selected so the member can check who went and confirm by saving. Once the saved attendance is reflected in the library, unrated shows appear in Needs review. |
| Needs review | Above the Stage archive filters, show the current member’s attended shows with no saved personal rating, newest first across all years. Open the existing personal score fields directly and save through the review outbox. Pending entries remain in the queue until the library confirms the rating. |
| Rating guide | When enabled in Settings, light the number itself on the archive, show details, Stats, and Home activity, with no badge or label beside it (`.tier-score`). The ramp is ordered: dim grey, brighter grey, warm white, full white, then gold for Encore alone. Scores strike like lamps the first time they are seen (`lib/lightUp.ts`), and only Encore keeps a slow shine and a follow spot. Both stop with the motion toggle and reduced motion. Stage-light badges remain in Settings, the editor preview, and the Classic ranking. The five tiers start at 0, 50, 70, 85, and 95 out of 100 across all display scales. The review editor previews manual ratings immediately and uses the existing Python calculation endpoint for weighted scores. |
| Concert review cards | **Share review** opens a 1080 × 1920 PNG preview using the concert artwork, venue, date, and personal score. Members can edit the review line, share the PNG through a supported device share sheet, or save it for Instagram Stories. The mobile share options scroll horizontally. Copy link and WhatsApp share the concert URL and keep its existing access rules. Publishing a review in Activity remains a separate action. |
| Hidden cancelled shows | Members can hide individual cancelled shows from their Concerts archive. The choice is stored per member in the current browser. Hiding closes the details, returns to the archive, and confirms with an Undo. **Show hidden concerts** reveals the records so they can be restored from concert details. Direct links and the shared library still open those records. |
| Friends | Open with one invite: a large headline, one name field, and the sign-up ticket, which prints the friend's name as it is typed. A new link replaces the field with Copy and Share. Below come three short steps, everyone invited with their status, then friends, followers, and shared activity as plain lists without panels. Requests waiting for an answer come first. |
| Archive year separators | In date order across multiple visible years, give each year a left-aligned outlined heading and extra space before the next year. Fade the numerals behind the first poster row. Keep a continuous grid for non-date sorts and single-year results. |
| Archive filters | Keep them to one line of plain text menus (year, status, genre, sort) with search and the show count, and no panel around them. Changed menus brighten and offer Clear. On phones, show search and a Filters button that opens the menus. A tile size slider sets how many posters sit side by side (2–6, or 1–3 on phones) and is remembered on the device, as is the list view beside it; size poster text from the tile, not the screen. On phones, Back to top stays hidden while the filter line is on screen. Classic keeps its own panel. |
| Year atmosphere | Filter posters by year alongside the existing search/status/genre/sort filters. Change the accent and pass a large decorative year behind the artwork. Year also scopes Replay; the hero and ribbon continue using their own library selections. |
| Ticket flip | Follow the pointer slightly; flip to real venue, seat, and attendee/companion values. Permit opening details from either side. The hidden face must not receive keyboard focus. |

Replay uses a quiet synthesized pulse only after explicit sound opt-in. It is not a music
stream, Spotify playback, or a promise of beat detection. Manual navigation must work with
motion disabled. Replay uses personal attendance, not every attended record in the shared library.

## Opening and blocked screens

The ticket from sign-up carries through the app's start. While the library loads, the ticket is
scanned at the door; it waits 0.3s so a fast start never flashes it, and after 8s offers Reload.
Show only the tabs the last member on the device had, never a guess. When someone cannot get in,
show a torn ticket, what happened, and only actions that can help: a refused invitation offers
help and sign out, not a retry. These screens have no navigation. All of it lives in
`frontend/src/components/show/` and `frontend/src/session/SessionScreens.tsx`.

## Motion language

Use slow ambient movement and short, decisive interactions. These are the current baseline
values, not a reason to duplicate animation definitions outside the Stage components:

| Motion | Baseline |
| --- | --- |
| Artwork / haze / beams | Approximately 20s / 11s / 12–16s loops, with staggered phases. |
| Floating ticket | 7s loop; flip approximately 0.85s. |
| Pointer tilt | Motion values and springs, stiffness 180 / damping 24; reset on leave or cancel. |
| Poster sweep | One 0.9s sweep on interaction. |
| Concert ribbon | 65s linear loop; pause on hover/focus. |
| Year change | Approximately 1s atmosphere and year passage. |
| Detail entrance | Approximately 0.75s shared artwork transition; 0.65s single flare, with staggered details. |
| Replay | 4.4s per show after Play; approximately 0.45s artwork transition. |

Use transform and opacity where possible. Avoid React state updates for every pointer movement.
Keep light bursts brief and interaction-driven; do not turn the page into a repeating strobe.
Preserve native scrolling and immediate access to controls—no scroll-jacking or entrance gate.

Always use `useCinematicMotion()` for shared pause, hidden-document, and OS reduced-motion state.
Use `useCinematicScene()` for offscreen ambient scenes. The hero pauses offscreen, and Stage
background animation pauses while Replay is open. With motion disabled, ticket flipping, year
selection, concert opening, and manual Replay navigation must still work without animated travel.

## Source map

Paths below are relative to the repository root.

| File | Responsibility |
| --- | --- |
| `frontend/src/App.tsx` | Query-string routes, lazy Stage loading, shared library/filter props, concert opening/closing, history, and focus restoration. |
| `frontend/src/components/stage/StageConcerts.tsx` | Hero, floating/flip ticket, ribbon, year filters, poster archive, and Replay eligibility. |
| `frontend/src/components/stage/StageEmpty.tsx` and `stage-empty.css` | The first-visit Concerts page, for a library with no shows. |
| `frontend/src/components/stage/StageReplay.tsx` | Native fullscreen dialog, playback/manual navigation, opt-in audio and cleanup. |
| `frontend/src/components/stage/stage.css` | Stage tokens, composition, responsive rules, effects, scoped detail theme, and reduced-motion overrides. |
| `frontend/src/components/stage/stage-surfaces.css` | Approved shared dialog, album journal/editor, detail, Stats, Live Recap, and Classic companion styling, scoped to `.stage-surface`. |
| `frontend/src/components/stage/stageDate.ts` | Display date-only values without shifting the concert date across time zones. |
| `frontend/src/components/AppHeader.tsx` and `frontend/src/components/AppHeader.css` | Shared centered header, navigation, actions, and bundled display-font declaration. |
| `frontend/src/components/stage/fonts/` | Shared display font and its OFL license. |
| `frontend/src/lib/stageTransition.ts` | Feature-detected native artwork transition and cleanup of temporary transition names. |
| `frontend/src/components/encore/ShowAlbum.tsx`, `showAlbums.ts` and `showAlbum.css` | The album behind a show: one card on Home, a section in show details, one prompt after a rating, and Up next on Albums. The card shows the album, one reason and two buttons; other choices sit behind More options. Guesses are labelled, and every album can be corrected. Festivals ask who the member saw. |
| `frontend/src/components/encore/ArtistPicker.tsx` | “Who do you listen to?”: the last sign-up step and a dialog on Albums. Sleeves stand in for artist photos, which Encore does not have. |
| `frontend/src/components/encore/TastePage.tsx` and `taste.css` | `/?view=taste`: top artists with their evidence, styles, decades, removed artists, the three switches, the listening summary and starting over. |
| `frontend/src/components/ConcertDetail.tsx` and `ConcertDetailOverlay.tsx` | Shared detail UI with an optional cinematic presentation; preserve Classic defaults. |
| `frontend/src/hooks/useCinematicMotion.ts` | Shared reduced-motion, pause, visibility, and scene state. |
| `frontend/src/components/cinematic/CinematicMotion.tsx` | Shared motion provider and toggle. |
| `frontend/src/lib/cinematic.ts` and `artwork.ts` | Featured-show selection and existing responsive artwork helpers. |
| `frontend/src/lib/metadata.ts` | View titles, canonical URLs, and alternate-view metadata. |
| `frontend/src/App.test.tsx` and `frontend/src/components/stage/StageReplay.test.tsx` | Route, interaction, personal Replay, and audio behavior regression coverage. |

The similarly named `frontend/src/components/cinematic/ConcertStage.tsx` is **Classic's featured concert panel**,
not the alternate Stage page. Record Room and Live Recap also live under `components/cinematic/`;
keep their established behavior when changing the shared motion provider.

## Companion pages

Home, Activity, Discover, Diary, Profile, Groups, and Photo recaps share the full-bleed Stage
artwork treatment and a responsive content gutter. Ambient lighting pauses outside the viewport
or when shared motion is disabled. Home opens with the
same `StageHero` scene as Concerts, with a countdown above the artist, then Discover and profile links.
Its recent activity uses archive posters, and nearby shows carry star and dismiss icons on the artwork. Use compact venue names and calendar
dates on Home cards. Activity loads older entries as the reader scrolls, and shows saved concert
reviews privately to their author alongside eligible shared posts. Keep the manual pagination
button for keyboard access and retry.

Albums, Stats, and Live Recap extend the approved Stage direction. Shared companion styles live
in `frontend/src/components/stage/companion.css`, scoped beneath `.stage-companion` and the
surface classes `.companion-albums`, `.companion-stats`, and `.companion-wrapped`. They use the
bundled Stage typeface, cream type, warm lighting, and near-black surfaces in both theme settings.

- **Albums / Record Room:** a large split heading and dimensional sleeve with a visible vinyl
  edge, followed by the complete selectable shelf. Keep the Grid option, arrow-key selection,
  selected-album persistence, journal opening, reviews, and real Spotify artwork. Empty libraries
  invite album search; never populate production with mock albums.
- **Stats:** oversized totals, attendance bars by year, and three highest-rated shows introduce
  the full rankings. **Render every supplied ranking in descending rating order, including zero;
  never restore the old 12-row limit.** Preserve the server's ranks and personal/shared scope.
  Each ranked artist links to its concert. Retain year comparisons, archive health/edit actions,
  both lyric breakdowns,
  monthly heatmap, artists, venues, genres, and archive stories. Section links use native anchors;
  hash navigation must not reset scrolling through the query-string router.
- **Live Recap (`/?view=recap`; the old `/?view=wrapped` link still opens it):** manually controlled chapters for the period overview, highest-rated show, first
  show, and latest show. Use actual attended shows, standalone scores, a large background year,
  and a tilted artwork ticket. Keep period selection, the full recap underneath, sharing, and
saving the recap card. Chapters reset when the selected period changes. No autoplay sound.

#### Commercial preview

The preview uses four primary destinations. Home leads with discovered show artwork, Activity
pairs each shared post with its catalog artwork when available. The signed-in member’s Profile
shows their favorite concert posters, recent reviews, ticket-style diary, and personal rating
distribution. On phones the posters use two columns and the journal sections stack. Profile
shortcuts retain Diary, Album reviews, Live Recap, Friends, Stats, and Settings. The four destinations move to a
safe-area-aware bottom bar on phones. Large type, artwork, and extra space mark section
boundaries across Stage and its companion pages. Concert ticket details and form focus indicators
retain their own visual treatments.

## Shared workflows

The October 2026 approved extension uses `.stage-surface` for add/edit concerts, artwork
selection, album search, album detail, and album review editing. These surfaces use a dark
Stage palette in both theme settings, condensed headings, open sections, and warm actions.
The concert editor keeps a real artwork and saved-rating sidebar visible while scrolling on
desktop; mobile dialogs fill the viewport. Form labels retain score ranges and validation,
while redundant instructional paragraphs are omitted. Manual ratings still require a reason.

Stage concert details use open score, fact, companion, and notes sections. Stats uses the member’s display scale, including zero. Keep the scale available in accessible names.
Live Recap keeps its film and shows a larger highest-rated poster alongside artist and month
summaries. Classic remains at `/?view=classic`, preserving its compact composition and
featured ticket while using the approved Stage colour and typography treatment.

Use the shared motion preference on every companion surface, pause ambient motion offscreen,
and keep the complete content usable when motion is disabled. Do not hide lyric
errors by removing their sections. Keep dense panels inside 320px/390px layouts; check actual
panel bounds as well as document overflow because clipped containers can hide oversized grids.

## Implementation details that must survive refactors

- Stage content stays lazy-loaded and its CSS stays scoped to `.stage-page`, `.stage-replay`,
  `.concert-detail-overlay-stage`, `.stage-companion`, `.stage-surface`, or the temporary root transition attribute. Preserve the
  scoped detail overrides that defeat Classic light-theme rules.
- Import the display font through the shared header CSS so Vite emits it under `/assets/`. Keep its license.
  Arbitrary `/fonts/` files are rejected by the current Vercel route allowlist; a local font load
  alone does not prove a production load works.
- Use `resizeArtwork` / `artworkSrcSet`, lazy-load archive imagery, and retain missing-image
  fallbacks. Do not create invented library records to make a composition look populated.
- Ratings are server results. Test missing values with `!= null`, not truthiness, so zero remains
  visible. Do not duplicate rating formulas in presentation code.
- Keep a single active `stage-artwork` transition name and remove temporary names after use.
  Preserve the transition fallback and the guard against opening a stale, asynchronously loaded
  detail after navigation has changed.
- Native dialogs retain Escape/close behavior and restore focus to the opener. Use `inert` on
  inactive ticket faces, but not on the pointer-clickable ribbon clones.
- Keep audio creation/resume behind the sound button; cancel timers and release audio resources
  when Replay closes. Opening the page or Replay must never create audible playback.

## Acceptance checks for future changes

Run the frontend commands in [frontend/README.md](../frontend/README.md). Then browser-check
the changed interactions; a successful build alone cannot establish the look or behavior.

1. Check `/` and `/?view=stage` render Stage; `/?view=classic` renders Classic. Logo and Concerts
   links always return to Stage. Check centered header alignment and its menus on desktop/mobile.
2. At desktop size, verify hero composition, ticket tilt/flip, poster hover/focus, and ribbon
   pause/click behavior, including the repeated portion of the strip.
3. Open a show from a poster, the ticket, and the ribbon. Check close, Escape, focus return,
   direct detail URLs, and browser back/forward. Existing details, setlists, and actions remain.
4. Change years with existing filters active. Check counts, empty results, lighting, and personal
   Replay eligibility. Test missing artwork/metadata, long artist names, and a zero rating using
   local fixtures rather than changing real user records.
5. Verify Replay starts paused and silent, manually navigates, plays/pauses, handles its final
   show, and returns focus on close. Check sound opt-in and unavailable-audio feedback.
6. Check 320px and 390px widths: no page-wide horizontal overflow, clipped artist names,
   unreachable ticket controls, or hover-only actions. Confirm the archive shortcut is in the
   mobile toolbar and the concert strip supports both native touch scrolling and visible keyboard focus.
7. Repeat relevant checks with motion paused, OS reduced motion, and a hidden/background tab.
   Test the transition fallback. Controls and content remain usable.
8. Check Stage and its detail overlay with Classic set to both light and dark. Inspect console
   errors and image/font requests. After a requested release, verify the canonical live Stage
   URL and font response separately from local checks.

Report verification as performed, not as a permanent claim that a past test count or deployment
is still current. Documentation-only work does not require rerunning animation QA or deploying.
