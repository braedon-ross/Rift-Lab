# League companion roadmap

## 1. Champion matchup finder

**Goal:** Search the enemy champion, select your role and compare picks from your saved champion pool. Make the lookup fast enough to use during champion select. Start with Support and ADC in Ranked Solo/Duo. Keep the entire champion roster searchable, and show role notes where there is evidence for the pick, including off-meta farming bot-laners.

Show each candidate's matchup win rate, number of games, and win rate for the same champion in the same role and dataset. This baseline helps distinguish a matchup advantage from a champion performing well overall. Treat the difference as contextual evidence. If timeline coverage is sufficient, add average gold difference at 15 minutes with its own sample count, so early lane performance and overall game results can tell different stories.

Show the patch, rank bracket, region coverage, source and last successful refresh with the results. Champion pool setup is a one-time step. The usual lookup is just choosing the visible enemy champion.

### Data and patch updates

- Get champion names and icons from Riot's Data Dragon. Check for new versions periodically and account for regional rollout and delays in asset updates.
- Use Riot Match-V5 to collect completed matches, or an authorized provider with a documented matchup feed. Match-V5 supplies match records, so this route needs a collector, storage and aggregation. Confirm real data access, coverage and refresh limits before promising rank-specific recommendations.
- Ingest on a schedule, deduplicate match IDs and validate champion IDs, queue, patch and opposing roles. Label the rank sampling method and region coverage. Publish results with rank filters only when the source supports them reliably.
- Build fresh aggregates for each gameplay patch. Display low-sample results as such and leave them out of the top picks. Show older stats only as an explicitly dated fallback. Where the source can distinguish a balance hotfix, collect a fresh sample for affected matchups. Where it can't, label the affected stats as potentially mixed.
- If refresh fails, retain the last verified snapshot with its original patch and timestamp. Publish new results only after the import validates.

**Champion catalogue:** The [champion notes](champions/README.md) cover the full roster and include guide links and a patch review date. Use them for role advice alongside the matchup stats. Review changed entries after each patch.

**First matchup milestone:** Support and ADC, one agreed ranked sample, a saved pool filter, and results backed by verified match records. Check one patch rollover, a rare matchup and a failed refresh before calling it usable.

## 2. Automatic match capture

Run a read-only desktop companion on the machine playing League. Use Riot's local Live Client Data API to detect an active match and record available stats and events. Save a timeline with farm, items, deaths and objectives, then show the review after the game.

**First milestone:** Capture one entire match automatically and verify that the resulting review matches the recorded timeline.

## 3. Personal improvement trends

Across recorded matches, compare early deaths and farming pace by champion and role. Link recurring patterns back to the matches they came from so they're easy to review.

## References

- [Riot League of Legends developer documentation and policies](https://developer.riotgames.com/docs/lol)
- [Riot API catalog, including Match-V5](https://developer.riotgames.com/apis#match-v5)
- [Riot developer portal and key limits](https://developer.riotgames.com/docs/portal)
