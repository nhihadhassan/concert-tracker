# ruff: noqa: E501
"""The styled 404 page. Kept in Python because the API bundle omits frontend files."""

NOT_FOUND_PAGE = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#100c13" />
    <meta name="robots" content="noindex" />
    <title>Page Not Found | Encore</title>
    <style>
      :root { color-scheme: dark; font-family: system-ui, sans-serif; background: #100c13; color: #f5eee7; }
      * { box-sizing: border-box; }
      body { display: grid; min-height: 100svh; margin: 0; padding: clamp(1.3rem, 6vw, 6rem); align-items: center; background: radial-gradient(ellipse at 25% 18%, #613137, transparent 58%), linear-gradient(117deg, transparent 29%, #ff8f591b 47%, transparent 63%), #100c13; }
      main { width: min(100%, 68rem); margin-inline: auto; }
      span { color: #ff966f; font-weight: 750; letter-spacing: .16em; }
      h1 { max-width: 12ch; margin: .65rem 0; font: 900 clamp(3rem, 9vw, 7rem) / .95 'Arial Narrow', system-ui, sans-serif; text-transform: uppercase; }
      p { margin: 0 0 1.3rem; color: #d3c1b7; }
      a { display: inline-flex; min-height: 46px; padding: 0 1rem; border-radius: .25rem; align-items: center; color: #24161b; background: #f0dfd1; font-weight: 750; text-decoration: none; }
      a:focus-visible { outline: 2px solid #ff966f; outline-offset: 4px; }
    </style>
  </head>
  <body>
    <main>
      <span>404 · ENCORE</span>
      <h1>This page missed the encore.</h1>
      <p>This link may be out of date.</p>
      <a href="/">Back to concerts</a>
    </main>
  </body>
</html>
"""
