# Sales launch website

The new public website for sales.zodo.ca: 13 pages, in the look shared with zodo.ca, roofing.zodo.ca and salon.zodo.ca.

## Warning: merging publishes it

Any push to `main` that changes `corporate-site/**`, `deploy/install-public-site.mjs` or `deploy/publish-public-site.sh` publishes the public website by itself. Keep this on a branch until [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) is cleared.

## What it changes

| Address | What happens |
| --- | --- |
| `/`, `/pricing`, `/book-demo`, `/contact` | New page. Demo booking and the contact form use the same server calls as before |
| `/features` and 8 pages under `/features/` | New |
| `/product`, `/solutions`, `/demo` and the 5 `/product/...` pages | Permanent redirect to the matching new page |
| `/about`, `/blog`, `/whats-new`, `/privacy-policy`, `/terms-of-service` | Same text, new header and footer |
| `/login`, `/signup`, every CRM screen and customer link | Not touched |

The older pages are still in `corporate-site/reference/`, so going back means reverting one merge.

## Where things are

- `pages.mjs`: all the text, titles and descriptions
- `demos.mjs`: the interactive examples
- `base.css`, `sales.css`, `chrome.css`: the look (`chrome.css` is the header and footer)
- `site.js`: the animations, with no libraries
- `img/`: real CRM screens filled with made-up customers
- `icons/`: Phosphor Icons, MIT licence

## Build and check

From the main folder of the repo, with Node 22:

```
node corporate-site/build.mjs
node corporate-site/test-build.mjs
node corporate-site/test-routing.mjs
```

The finished pages are in `corporate-site/dist`. To look at them, run `npm run dev` in `frontend` and open the address it shows.
