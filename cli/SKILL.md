---
name: cdn-share
description: Publish HTML pages, Markdown and other static files as private-link doc shares on the user's my.cdn with the `cdn-share` CLI, list or delete them, or read one back. Use when the user asks to share, publish or host an HTML artifact, report or Markdown doc, or pastes a /d/ share link.
---

# cdn-share

`cdn-share` uploads files to the user's my.cdn and prints a link like `https://<cdn>/d/<name>-<random>/`.
Anyone with the link can view it. Nobody can list shares without the user's token, so the link is the secret.

```sh
cdn-share report.html                 # one file; the URL shows it
cdn-share ./site                      # a folder; index.html or index.md is the page, relative links work
cdn-share ./site launch-notes         # choose the name part of the URL
cat page.html | cdn-share -f page.html
cdn-share -e <url-or-slug> ./site     # replace a share's files, keep its URL
cdn-share ls                          # url, updated, file count, title
cdn-share cat <url>[/path]            # print a file's source (entry file by default)
cdn-share rm <url-or-slug>
```

- `.md` files render as styled pages. `.html` is served as is.
- Pages run in a sandbox: scripts work and can `fetch()` sibling files with relative URLs, but `localStorage` and cookies are unavailable.
- Limits: 25 MB per file, 50 MB and 200 files per share. Dotfiles in folders are skipped.
- Prefer one self-contained `.html` or `.md` file unless the files really belong together.
- To read a share someone pasted, use `cdn-share cat <url>`.
