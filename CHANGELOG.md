# Changelog

All notable changes to this project are written here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) for the database
service (`package.json`).

From the release after 0.1.0 on, each section is written by release-please
from the Conventional Commits on `main`, in the release pull request, in its
own format (a version heading linking the comparison, entries linking their
commits) under the Keep a Changelog section names; a released section is not
edited by hand.

## [0.51.0](https://github.com/mavrovde/viafrei-database/compare/v0.50.1...v0.51.0) (2027-01-01)


### Added

* pairs of road works written by the ingestor, and the last two road feeds (0474) ([#313](https://github.com/mavrovde/viafrei-database/issues/313)) ([8def1da](https://github.com/mavrovde/viafrei-database/commit/8def1da25be871e3a3731a9b952872648ec23256))

## [0.50.1](https://github.com/mavrovde/viafrei-database/compare/v0.50.0...v0.50.1) (2027-01-01)


### Fixed

* the driving rules say what the law says on 1 January 2027 ([#311](https://github.com/mavrovde/viafrei-database/issues/311)) ([4f4813c](https://github.com/mavrovde/viafrei-database/commit/4f4813cd217e4748827117c81af099e2896d87f3))

## [0.50.0](https://github.com/mavrovde/viafrei-database/compare/v0.49.0...v0.50.0) (2027-01-01)


### Added

* indexes for places by name around a point and by operator ([#309](https://github.com/mavrovde/viafrei-database/issues/309)) ([28183c4](https://github.com/mavrovde/viafrei-database/commit/28183c4c230c2754168d2e8fd9c07f52a3f797c0))


### Fixed

* **test:** a suite that runs over midnight counts from its database's day ([#308](https://github.com/mavrovde/viafrei-database/issues/308)) ([8f7a139](https://github.com/mavrovde/viafrei-database/commit/8f7a1392a28a23e0112c5db910852815d575d41b))

## [0.49.0](https://github.com/mavrovde/viafrei-database/compare/v0.48.0...v0.49.0) (2026-12-31)


### Added

* a place of OpenStreetMap may have no name, whatever its kind ([#306](https://github.com/mavrovde/viafrei-database/issues/306)) ([1d87f6e](https://github.com/mavrovde/viafrei-database/commit/1d87f6eaca044c3419af844ff72daa596a6d7621))


### Build and CI

* a release goes out when it is ready, the nights are its insurance ([#300](https://github.com/mavrovde/viafrei-database/issues/300)) ([8049234](https://github.com/mavrovde/viafrei-database/commit/8049234b72153f3b64903a1345aa9e7e99c7e368))
* an outside service is asked again inside the step ([#302](https://github.com/mavrovde/viafrei-database/issues/302)) ([79f77e3](https://github.com/mavrovde/viafrei-database/commit/79f77e364fd7d88690edb35bc4ccdd0e946b7ac5))
* automatic updates take no machine from a release ([#301](https://github.com/mavrovde/viafrei-database/issues/301)) ([0544801](https://github.com/mavrovde/viafrei-database/commit/054480133293728f908bb83f0a17e7ff69c4e491))
* heavy tests run once a night, a release waits for none of them ([#298](https://github.com/mavrovde/viafrei-database/issues/298)) ([8d4f9cc](https://github.com/mavrovde/viafrei-database/commit/8d4f9ccd34ea55f2a1658b8f1aa89071b45386c8))
* the causes of jobs that were red once and then green ([#305](https://github.com/mavrovde/viafrei-database/issues/305)) ([2556eba](https://github.com/mavrovde/viafrei-database/commit/2556eba77b5e51b0ef3d4a4b1b75ba713de32526))

## [0.48.0](https://github.com/mavrovde/viafrei-database/compare/v0.47.0...v0.48.0) (2026-12-30)


### Added

* room for all facts of a place, and car parks without a name ([#296](https://github.com/mavrovde/viafrei-database/issues/296)) ([23dd11d](https://github.com/mavrovde/viafrei-database/commit/23dd11d080a3fb457127e8eb1887f71dd96a1052))

## [0.47.0](https://github.com/mavrovde/viafrei-database/compare/v0.46.0...v0.47.0) (2026-12-29)


### Added

* retention without a dump, live refreshes of any source, a rebuild that waits ([#294](https://github.com/mavrovde/viafrei-database/issues/294)) ([dccb324](https://github.com/mavrovde/viafrei-database/commit/dccb3248902ca46562d982f11db5e95d58be2a96))


### Documentation

* a short README, details in documents of their own, a check of links ([#292](https://github.com/mavrovde/viafrei-database/issues/292)) ([e33a831](https://github.com/mavrovde/viafrei-database/commit/e33a831841d2a0c629c3dfdd81a1f70a27d9d5a8))

## [0.46.0](https://github.com/mavrovde/viafrei-database/compare/v0.45.1...v0.46.0) (2026-12-28)


### Added

* **addresses:** the page addresses are kept here, and none is dropped any more ([#290](https://github.com/mavrovde/viafrei-database/issues/290)) ([46f5234](https://github.com/mavrovde/viafrei-database/commit/46f5234d5b32c0a386f029ec50529a128c3d6021))

## [0.45.1](https://github.com/mavrovde/viafrei-database/compare/v0.45.0...v0.45.1) (2026-12-28)


### Tests

* **0456:** the row security of the former addresses is checked itself ([#288](https://github.com/mavrovde/viafrei-database/issues/288)) ([fede7a8](https://github.com/mavrovde/viafrei-database/commit/fede7a85a234ddc59146365eb279354b181f5e95))

## [0.45.0](https://github.com/mavrovde/viafrei-database/compare/v0.44.0...v0.45.0) (2026-12-28)


### Added

* **db:** the API reads the earlier page addresses of exits, stops and filling stations (0457) ([#286](https://github.com/mavrovde/viafrei-database/issues/286)) ([86f8c68](https://github.com/mavrovde/viafrei-database/commit/86f8c68e04bf7c3479a33a193f1671e539295086))

## [0.44.0](https://github.com/mavrovde/viafrei-database/compare/v0.43.0...v0.44.0) (2026-12-26)


### Added

* **db:** the API reads the former addresses of charging pages (0456) ([#277](https://github.com/mavrovde/viafrei-database/issues/277)) ([b05cb27](https://github.com/mavrovde/viafrei-database/commit/b05cb2790148b9f300029ec5204121510f68be4b))


### Build and CI

* the full mutation run goes every night, not at the release ([#273](https://github.com/mavrovde/viafrei-database/issues/273)) ([b37d8f1](https://github.com/mavrovde/viafrei-database/commit/b37d8f1d616b0ce0c819eda747f82b562e088073))

## [0.43.0](https://github.com/mavrovde/viafrei-database/compare/v0.42.0...v0.43.0) (2026-12-25)


### Added

* **db:** first step to tables by domain: lifts, road works and lorry rules (0451 to 0454) ([#270](https://github.com/mavrovde/viafrei-database/issues/270)) ([95b4fb5](https://github.com/mavrovde/viafrei-database/commit/95b4fb52581dc42c2c02b93505e6c4efbaa0cadb))


### Fixed

* **register:** thirteen charging feeds carry the licence their offers name, and DWD warnings the note on their borders (0455) ([#272](https://github.com/mavrovde/viafrei-database/issues/272)) ([c1ee82d](https://github.com/mavrovde/viafrei-database/commit/c1ee82dd2a7bf1439885f3ad67458a145c9be2d2))


### Documentation

* **migrations:** 0452 leaves no way back to a platform release before 2.6.107, which writes the dropped tables ([95b4fb5](https://github.com/mavrovde/viafrei-database/commit/95b4fb52581dc42c2c02b93505e6c4efbaa0cadb))

## [0.42.0](https://github.com/mavrovde/viafrei-database/compare/v0.41.0...v0.42.0) (2026-12-25)


### Added

* the ingestor may write the remaining shared tables (0450), a deadlock is retried ([#267](https://github.com/mavrovde/viafrei-database/issues/267)) ([c195950](https://github.com/mavrovde/viafrei-database/commit/c195950f85db79e0e40f945485b7805533fb90f4))


### Documentation

* **migrations:** 0450 waits for the writers of live calls, whose transactions take up to a minute; a migrate from the command line needs DB_MIGRATE_LOCK_ATTEMPTS=10 ([c195950](https://github.com/mavrovde/viafrei-database/commit/c195950f85db79e0e40f945485b7805533fb90f4))

## [0.41.0](https://github.com/mavrovde/viafrei-database/compare/v0.40.1...v0.41.0) (2026-12-25)


### Added

* the ingestor may write the low-emission zones ([#265](https://github.com/mavrovde/viafrei-database/issues/265)) ([48498f6](https://github.com/mavrovde/viafrei-database/commit/48498f6788b502a553c58adac1ee2148a2fe3527))

## [0.40.1](https://github.com/mavrovde/viafrei-database/compare/v0.40.0...v0.40.1) (2026-12-25)


### Fixed

* a release judges what it changed within its time, and a rebuild whose cancel fails is cut ([#263](https://github.com/mavrovde/viafrei-database/issues/263)) ([7861b2c](https://github.com/mavrovde/viafrei-database/commit/7861b2c11629790868657926a8fe94255543139d))

## [0.40.0](https://github.com/mavrovde/viafrei-database/compare/v0.39.0...v0.40.0) (2026-12-25)


### Added

* reindex, retention for every schema, a maintenance report, and an index on the source of the platform rows ([#262](https://github.com/mavrovde/viafrei-database/issues/262)) ([1d04de8](https://github.com/mavrovde/viafrei-database/commit/1d04de84c54cedbd036ee951953d2edd82c6f022))


### Build and CI

* a pull request counts for main alone, and rules, owned objects and settings select their mutants ([#261](https://github.com/mavrovde/viafrei-database/issues/261)) ([a8dbe95](https://github.com/mavrovde/viafrei-database/commit/a8dbe9576ee917c8c88d624f3a84395f4fec332f))
* a release in minutes, with every mutant its changes can move ([#259](https://github.com/mavrovde/viafrei-database/issues/259)) ([a6c1672](https://github.com/mavrovde/viafrei-database/commit/a6c1672152d2680544239f45a3f7f5a1ef7833d6))
* images are built for linux/amd64 only ([a6c1672](https://github.com/mavrovde/viafrei-database/commit/a6c1672152d2680544239f45a3f7f5a1ef7833d6))

## [0.39.0](https://github.com/mavrovde/viafrei-database/compare/v0.38.0...v0.39.0) (2026-12-24)


### Added

* open road features by source and kind, credits for ten open-data lists ([#257](https://github.com/mavrovde/viafrei-database/issues/257)) ([629041c](https://github.com/mavrovde/viafrei-database/commit/629041cf5e1f28f004ffa25e39577f7438309455))

## [0.38.0](https://github.com/mavrovde/viafrei-database/compare/v0.37.0...v0.38.0) (2026-12-24)


### Added

* the ingestor's connection limit is a setting, and Hamburg's credit lines ([#255](https://github.com/mavrovde/viafrei-database/issues/255)) ([800fd0a](https://github.com/mavrovde/viafrei-database/commit/800fd0a46817481df2a28e95425416ebdad9bafe))

## [0.37.0](https://github.com/mavrovde/viafrei-database/compare/v0.36.1...v0.37.0) (2026-12-24)


### Added

* **db:** readers-only road events behind a switch, kept changes by config, marks on readings, places re-keyed (0438 to 0442) ([#252](https://github.com/mavrovde/viafrei-database/issues/252)) ([4a87dd7](https://github.com/mavrovde/viafrei-database/commit/4a87dd7f20a4cb975af14f072926a210d8b50ff8))

## [0.36.1](https://github.com/mavrovde/viafrei-database/compare/v0.36.0...v0.36.1) (2026-12-23)


### Fixed

* **db:** the test of 0431 covers a source that only the register names ([#249](https://github.com/mavrovde/viafrei-database/issues/249)) ([11140a3](https://github.com/mavrovde/viafrei-database/commit/11140a36bce9c4d86f68ef576a1976aed43d2fea))

## [0.36.0](https://github.com/mavrovde/viafrei-database/compare/v0.35.0...v0.36.0) (2026-12-23)


### Added

* **db:** sources of one licence need no migration, answers facts, unused tables gone, kept answers (0431 to 0437) ([#247](https://github.com/mavrovde/viafrei-database/issues/247)) ([c48b972](https://github.com/mavrovde/viafrei-database/commit/c48b972327a0bce9922e10cc0b517ec80e4163de))

## [0.35.0](https://github.com/mavrovde/viafrei-database/compare/v0.34.0...v0.35.0) (2026-12-23)


### Added

* **db:** a new kind of place and a new charging feed need no migration (0425 to 0430) ([#245](https://github.com/mavrovde/viafrei-database/issues/245)) ([9e3f002](https://github.com/mavrovde/viafrei-database/commit/9e3f0028da6785b64533b63700457183ce9c4335))

## [0.34.0](https://github.com/mavrovde/viafrei-database/compare/v0.33.0...v0.34.0) (2026-12-23)


### Added

* **db:** thirteen more tables take a new source without a migration (0423), and the API may read city traffic and coach departures (0424) ([#243](https://github.com/mavrovde/viafrei-database/issues/243)) ([b7dccd1](https://github.com/mavrovde/viafrei-database/commit/b7dccd129f6301e715680679cddb2682e4621d54))

## [0.33.0](https://github.com/mavrovde/viafrei-database/compare/v0.32.0...v0.33.0) (2026-12-23)


### Added

* **db:** a source's facts come from its config, not from the schema (0422) ([#241](https://github.com/mavrovde/viafrei-database/issues/241)) ([ba9f583](https://github.com/mavrovde/viafrei-database/commit/ba9f583b9ff7acf3745a6d807d089601a0e841e4))

## [0.32.0](https://github.com/mavrovde/viafrei-database/compare/v0.31.0...v0.32.0) (2026-12-22)


### Added

* **db:** 0421 lets the ingestor append to the four history tables ([#238](https://github.com/mavrovde/viafrei-database/issues/238)) ([b9e85ba](https://github.com/mavrovde/viafrei-database/commit/b9e85bafdcc790a40bbc5d5fea1508f185288675))

## [0.31.0](https://github.com/mavrovde/viafrei-database/compare/v0.30.0...v0.31.0) (2026-12-22)


### Added

* **db:** fewer index writes on the SIRI calls, roadworks beside the road by position, six tables for the ingestor ([#236](https://github.com/mavrovde/viafrei-database/issues/236)) ([44602cb](https://github.com/mavrovde/viafrei-database/commit/44602cb54be161dceac5a0fdb9253b75f95de58a))

## [0.30.0](https://github.com/mavrovde/viafrei-database/compare/v0.29.0...v0.30.0) (2026-12-22)


### ⚠ BREAKING CHANGES

* **roles:** the role viafrei_digest is gone. Before a pin back to 0.28.0 or older, create it again: create role viafrei_digest with nosuperuser inherit nocreaterole nocreatedb login noreplication nobypassrls;

### Added

* **control:** the DWD warnings' status, holdings and figure follow the feed that is written now (0417) ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))
* **ingestor:** 0416 lets the ingestor write the feeds handed to it into seven existing tables ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))


### Fixed

* **migrate:** a lock timeout in a file without a transaction no longer says that nothing was applied ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))
* **release:** the mutant v0.29.0's release left alive plants a grant the schema does not hold ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))


### Changed

* **charging:** 0414 indexes charging_points by provider_point_id alone for the API's status twins ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))
* **lorry:** 0415 gives lorry_sevas geom_utm, its geometry in EPSG:25832 kept by a trigger, for a planar distance ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))


### Documentation

* **release:** 0.29.0 was tagged and never published, 0.30.0 contains it ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))


### Build and CI

* migrate once per coverage shard, not once per test file, and cut five shards ([#235](https://github.com/mavrovde/viafrei-database/issues/235)) ([251f26a](https://github.com/mavrovde/viafrei-database/commit/251f26ac9d512e476990a166487a3dcbf76288c4))
* **release:** the mutation set runs in sixty-three shards ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))


### Chores

* **roles:** 0413 drops the retired digest's role viafrei_digest and its password step ([ad17c6c](https://github.com/mavrovde/viafrei-database/commit/ad17c6cc9ae2edd330bf7b5669442e29a04d8b64))

## [0.29.0](https://github.com/mavrovde/viafrei-database/compare/v0.28.0...v0.29.0) (2026-12-22)

0.29.0 was tagged but never published: its release stopped in the mutation check, on a mutant that 0412 had made equivalent, so no 0.29.0 image exists. 0.30.0 contains everything listed under 0.29.0 below.


### Added

* **register:** 0411 gives toll_collect_sid the SID terms' purpose clause as its purpose note ([#230](https://github.com/mavrovde/viafrei-database/issues/230)) ([0d8d423](https://github.com/mavrovde/viafrei-database/commit/0d8d4236863a2876c449cf91c1820e1f8629dfe5))
* **roads:** the API's role reads the city roadworks of domains.road_works (0412) ([#231](https://github.com/mavrovde/viafrei-database/issues/231)) ([2e8dcef](https://github.com/mavrovde/viafrei-database/commit/2e8dcef3896455209117e7fd6917e1a09b8a7d0c))


### Fixed

* **register:** register rows for dwd-warnungen-gemeinden, dwd-cap-en and delfi-punctuality (0410) ([#229](https://github.com/mavrovde/viafrei-database/issues/229)) ([e684acd](https://github.com/mavrovde/viafrei-database/commit/e684acd13752ff592dd85ac7e986b092ae759c26))

## [0.28.0](https://github.com/mavrovde/viafrei-database/compare/v0.27.0...v0.28.0) (2026-12-22)


### Added

* **db:** 0405-0409 the domain tables of SIRI calls and alerts, station access, lorry restrictions, traffic flow and sharing ([#20](https://github.com/mavrovde/viafrei-database/issues/20), [#21](https://github.com/mavrovde/viafrei-database/issues/21), [#23](https://github.com/mavrovde/viafrei-database/issues/23), [#24](https://github.com/mavrovde/viafrei-database/issues/24), [#25](https://github.com/mavrovde/viafrei-database/issues/25)) ([#227](https://github.com/mavrovde/viafrei-database/issues/227)) ([5ebf2b5](https://github.com/mavrovde/viafrei-database/commit/5ebf2b5f520c511d8f3781e45594d2b1d90ae2eb))

## [0.27.0](https://github.com/mavrovde/viafrei-database/compare/v0.26.0...v0.27.0) (2026-12-22)


### Added

* **db:** 0403 the ingestor role writes the OSM geocoding tables ([#223](https://github.com/mavrovde/viafrei-database/issues/223)) ([9de0067](https://github.com/mavrovde/viafrei-database/commit/9de0067a2946a52d25dfc20e2e556969b5512a25))
* **db:** 0404 registers the 37 shown AFIR families ([#225](https://github.com/mavrovde/viafrei-database/issues/225)) ([b6c4e81](https://github.com/mavrovde/viafrei-database/commit/b6c4e8188db0b176a9d0bb8bd78c24efc27abf0c))


### Fixed

* **db:** kill the two mutants v0.26.0's release left alive ([#226](https://github.com/mavrovde/viafrei-database/issues/226)) ([6e87f14](https://github.com/mavrovde/viafrei-database/commit/6e87f145a18f6f8375182837350c8e3d37f7a365))

## [0.26.0](https://github.com/mavrovde/viafrei-database/compare/v0.25.0...v0.26.0) (2026-12-21)


### Added

* contract lists as tables (0398) and the probe-key delete gated on the issued plan (0399) ([#218](https://github.com/mavrovde/viafrei-database/issues/218)) ([5a305d5](https://github.com/mavrovde/viafrei-database/commit/5a305d524fc7242849b00a706cb261e32d52b99b))
* **db:** 0401 partial index of the recorded SIRI calls by aimed departure ([#221](https://github.com/mavrovde/viafrei-database/issues/221)) ([fc3117b](https://github.com/mavrovde/viafrei-database/commit/fc3117b6499d105db6c03a8c3ed406d6d21b2e23))
* **db:** 0402 source_family_rules, each known family's resolved source rule, so readers join a family's rule by name instead of matching every pattern (viafrei-api [#63](https://github.com/mavrovde/viafrei-database/issues/63)) ([#222](https://github.com/mavrovde/viafrei-database/issues/222)) ([6fe1455](https://github.com/mavrovde/viafrei-database/commit/6fe14559683ee81637ebce86aafa04a5dfac7fa6))


### Fixed

* **db:** 0400 links the three licence labels production's sources carried with no URL, and a test holds every published label to one ([#219](https://github.com/mavrovde/viafrei-database/issues/219)) ([a313d08](https://github.com/mavrovde/viafrei-database/commit/a313d08c6e73dc9eb0d28e1b53eb00c98589438a))

## [0.25.0](https://github.com/mavrovde/viafrei-database/compare/v0.24.0...v0.25.0) (2026-12-21)


### Added

* **db:** 0397 domains.transit_punctuality, the punctuality of every area kept for the API's area read (viafrei-api issue 507) ([#216](https://github.com/mavrovde/viafrei-database/issues/216)) ([3f5e2b2](https://github.com/mavrovde/viafrei-database/commit/3f5e2b2061554ee97f47958657d1d766451fd0fc))

## [0.24.0](https://github.com/mavrovde/viafrei-database/compare/v0.23.0...v0.24.0) (2026-12-21)


### Added

* 0395 registers the 52 AFIR charging feeds for the ingestor writer ([#206](https://github.com/mavrovde/viafrei-database/issues/206)) ([6f25be2](https://github.com/mavrovde/viafrei-database/commit/6f25be2260dca94cf82f3a1c3eb91c5618d6d20b))
* 0396 lets the API read the ingestor's weather warnings ([#215](https://github.com/mavrovde/viafrei-database/issues/215)) ([3a46e37](https://github.com/mavrovde/viafrei-database/commit/3a46e37c78dff9cee5b80eff4dc385e20e6413f8))


### Dependencies

* Bump node from 26.14.0-alpine3.24 to 26.15.0-alpine3.24 ([#207](https://github.com/mavrovde/viafrei-database/issues/207)) ([e5ea244](https://github.com/mavrovde/viafrei-database/commit/e5ea24402f29ebe498dca212b5332c29b47203c5))
* Bump the dev-tooling group with 4 updates ([#212](https://github.com/mavrovde/viafrei-database/issues/212)) ([c92a0f4](https://github.com/mavrovde/viafrei-database/commit/c92a0f4a8a52c7d1380c6713d607ed07f17e00e3))


### Build and CI

* bump github/codeql-action init, analyze and upload-sarif to 4.39.6 together ([#213](https://github.com/mavrovde/viafrei-database/issues/213)) ([9bb9d0c](https://github.com/mavrovde/viafrei-database/commit/9bb9d0cde8c256c15b9586d41a7049beb52ac445))
* Bump github/codeql-action/upload-sarif from 4.39.5 to 4.39.6 ([#209](https://github.com/mavrovde/viafrei-database/issues/209)) ([8179b33](https://github.com/mavrovde/viafrei-database/commit/8179b33af55a4f52d0ceddebc99419d3831f2284))
* Bump googleapis/release-please-action from 5.0.0 to 5.0.2 ([#208](https://github.com/mavrovde/viafrei-database/issues/208)) ([819dcfa](https://github.com/mavrovde/viafrei-database/commit/819dcfa70bd67a04e5eeb520c1b3f66a5cabea3d))

## [0.23.0](https://github.com/mavrovde/viafrei-database/compare/v0.22.0...v0.23.0) (2026-12-20)


### Added

* **db:** 0394 the ingestor writes its own feed_runs; the AFIR display ruling in contract_source_rules, fail-closed ([#204](https://github.com/mavrovde/viafrei-database/issues/204)) ([b3dab4d](https://github.com/mavrovde/viafrei-database/commit/b3dab4d7d36ba1a7f4748aaf6c551d30a74a65d2))

## [0.22.0](https://github.com/mavrovde/viafrei-database/compare/v0.21.1...v0.22.0) (2026-12-20)


### Added

* **perf:** migration 0393, indexes and an analyze setting for the site's API plan gate reads ([#202](https://github.com/mavrovde/viafrei-database/issues/202)) ([692ab77](https://github.com/mavrovde/viafrei-database/commit/692ab7755b17d041b547a16fd5b0cb35fc956e29))

## [0.21.1](https://github.com/mavrovde/viafrei-database/compare/v0.21.0...v0.21.1) (2026-12-20)


### Fixed

* **release:** publish the 0.21.0 schema as 0.21.1, its tag having failed at the mutation check ([#199](https://github.com/mavrovde/viafrei-database/issues/199)) ([5ba3bac](https://github.com/mavrovde/viafrei-database/commit/5ba3bac18cfbfe57450db663a6c90586fc288e0c))


### Build and CI

* **release:** sixty mutation shards on v0.21.0's measured costs, so each plans 7.1 of its 15 minutes ([#200](https://github.com/mavrovde/viafrei-database/issues/200)) ([b93b1c6](https://github.com/mavrovde/viafrei-database/commit/b93b1c622fc2155436688fcb1dc150b07ed16d42))

## [0.21.0](https://github.com/mavrovde/viafrei-database/compare/v0.20.0...v0.21.0) (2026-12-20)


### Added

* **charging:** one charging set for both writers, heap-only point updates, unread views dropped (0389-0392) ([#196](https://github.com/mavrovde/viafrei-database/issues/196)) ([8ac56ce](https://github.com/mavrovde/viafrei-database/commit/8ac56ceba90fb462f7de961922c5680584b29b0d))

## [0.20.0](https://github.com/mavrovde/viafrei-database/compare/v0.19.0...v0.20.0) (2026-12-18)


### Added

* release migrations 0385-0388 as a minor, as the README's rule asks (a minor adds migrations) ([#195](https://github.com/mavrovde/viafrei-database/issues/195)) ([627f27a](https://github.com/mavrovde/viafrei-database/commit/627f27a3607c91b59d97a222aaaa241c1d83a29e))


### Changed

* migrations 0385-0388, the schema optimised from production's statements ([#144](https://github.com/mavrovde/viafrei-database/issues/144)) ([#193](https://github.com/mavrovde/viafrei-database/issues/193)) ([fec635d](https://github.com/mavrovde/viafrei-database/commit/fec635da69c0e3034916f77e87d7af942652c359))

### For the deployment

* 0385 drops 53 indexes that no statement scanned for at least 7 days (`drop index concurrently if exists`, outside a transaction, `lock_timeout` 5s). Each drop waits for open transactions on its table but blocks no reader or writer. A drop that hits the timeout stops the migration; the file is idempotent, so run it again. The five lorry `*_contract_geography` indexes stay. It frees less than 387 MB, the size counted for the 58 first candidates.
* 0386 and 0388 build their indexes concurrently (`lock_timeout` 30s). 0387 sets per-table autovacuum thresholds and fillfactor (trips and stops 70, weather_warnings and road_events 80; `lock_timeout` 5s). The fillfactor applies to pages written after it.
* Rollback: an older image does not recreate the dropped indexes, and it does not need to. Its migrator ignores the newer ledger rows (AHEAD), and no statement of viafrei-api 2.15.0, which runs in production, reads a dropped index. Every statement returns the same rows. If a plan turns out to need one of the indexes, a later migration recreates it from 0385's `-- rollback:` lines (`create index concurrently if not exists …`).

## [0.19.0](https://github.com/mavrovde/viafrei-database/compare/v0.18.0...v0.19.0) (2026-12-18)


### Added

* release migrations 0383 and 0384 as a minor, as the README's rule asks (a minor adds migrations) ([#192](https://github.com/mavrovde/viafrei-database/issues/192)) ([3bee109](https://github.com/mavrovde/viafrei-database/commit/3bee10982de66076573f6d8a0ecb4eae5d08a943))


### Changed

* migration 0383, eight hot tables analysed and vacuumed by their measured change rate ([#189](https://github.com/mavrovde/viafrei-database/issues/189)) ([7815ad8](https://github.com/mavrovde/viafrei-database/commit/7815ad862345144423fa871a12adb045867f1095))
* migration 0384, a partial GiST of transit_stop_modes for each of rail, S-Bahn, underground and tram (api [#338](https://github.com/mavrovde/viafrei-database/issues/338)) ([#190](https://github.com/mavrovde/viafrei-database/issues/190)) ([5cc46bd](https://github.com/mavrovde/viafrei-database/commit/5cc46bda65f97b3a245b9414e9f369580507c31d))

## [0.18.0](https://github.com/mavrovde/viafrei-database/compare/v0.17.1...v0.18.0) (2026-12-17)


### Added

* migrations 0378-0382, indexes for the charging energy read and the station list, the pause read once, small hot tables analysed less ([#187](https://github.com/mavrovde/viafrei-database/issues/187)) ([fb4b15a](https://github.com/mavrovde/viafrei-database/commit/fb4b15ad521a1aeeec25d50677d393e70440df46))

## [0.17.1](https://github.com/mavrovde/viafrei-database/compare/v0.17.0...v0.17.1) (2026-12-17)


### Fixed

* **roles:** the role password step is not tracked by pg_stat_statements ([#186](https://github.com/mavrovde/viafrei-database/issues/186)) ([5b68685](https://github.com/mavrovde/viafrei-database/commit/5b68685b1dc3184b793d6e3ef4780abed3046472))


### Dependencies

* Bump node from 26.13.1-alpine3.24 to 26.14.0-alpine3.24 ([#180](https://github.com/mavrovde/viafrei-database/issues/180)) ([d8c3dde](https://github.com/mavrovde/viafrei-database/commit/d8c3dde30d2dacbd99051544cc66e830873d1c10))


### Build and CI

* Bump actions/setup-node from 7.1.0 to 7.2.0 ([#181](https://github.com/mavrovde/viafrei-database/issues/181)) ([fd88ec9](https://github.com/mavrovde/viafrei-database/commit/fd88ec94742e644d3acb0c6237eeec92380bfccb))

## [0.17.0](https://github.com/mavrovde/viafrei-database/compare/v0.16.1...v0.17.0) (2026-12-15)


### Added

* migration 0377, the DHID B-trees of the station facilities read ([74bc079](https://github.com/mavrovde/viafrei-database/commit/74bc0790228f697cfb0737864023cb4763c69a1a))


### Documentation

* how the schema ships and who reads it; name viafrei-web ([#182](https://github.com/mavrovde/viafrei-database/issues/182)) ([2a5f7fe](https://github.com/mavrovde/viafrei-database/commit/2a5f7fe1c0dcc5ac53280880bbf9c42740671a62))

## [0.16.1](https://github.com/mavrovde/viafrei-database/compare/v0.16.0...v0.16.1) (2026-12-13)


### Fixed

* **schema:** migration 0376, road_events_feed_key_live keys closed_at too ([#178](https://github.com/mavrovde/viafrei-database/issues/178)) ([84a0a81](https://github.com/mavrovde/viafrei-database/commit/84a0a819cf84e71ac4812796b96aae58caf7e83f))


### Build and CI

* bump GitHub Actions (codeql-action 4.39.5, cosign-installer 4.1.4, sbom-action 0.24.4) ([#177](https://github.com/mavrovde/viafrei-database/issues/177)) ([5090a04](https://github.com/mavrovde/viafrei-database/commit/5090a04f6747e7035f346757d94c2737c7677f55))

## [0.16.0](https://github.com/mavrovde/viafrei-database/compare/v0.15.0...v0.16.0) (2026-12-13)


### Added

* migration 0375, the live road events of one feed get their own feed_key index ([#175](https://github.com/mavrovde/viafrei-database/issues/175)) ([13b09ec](https://github.com/mavrovde/viafrei-database/commit/13b09eccf5faa34154f76134f15c5818e29fb9d5))

## [0.15.0](https://github.com/mavrovde/viafrei-database/compare/v0.14.1...v0.15.0) (2026-12-10)


### Added

* migration 0374, the closed charging sites get their own nearest-first GiST ([#173](https://github.com/mavrovde/viafrei-database/issues/173)) ([11e6258](https://github.com/mavrovde/viafrei-database/commit/11e62588b154e44a08476c1addae91ff9b50f869))

## [0.14.1](https://github.com/mavrovde/viafrei-database/compare/v0.14.0...v0.14.1) (2026-12-10)


### Fixed

* **release:** a reversible SNYK_DISABLED switch lets a release publish while Snyk cannot run ([#171](https://github.com/mavrovde/viafrei-database/issues/171)) ([15c9096](https://github.com/mavrovde/viafrei-database/commit/15c909627e0a27a89aa3b2da126dc7cd6139819d))

## [0.14.0](https://github.com/mavrovde/viafrei-database/compare/v0.13.0...v0.14.0) (2026-12-10)


### Added

* api_reader reads the translation cache; bound values out of its logs; the spot read's charging-list index (0373) ([#169](https://github.com/mavrovde/viafrei-database/issues/169)) ([9bd1b5f](https://github.com/mavrovde/viafrei-database/commit/9bd1b5f2b3f8db66b8aae3421b1934558b6ac3ae))

## [0.13.0](https://github.com/mavrovde/viafrei-database/compare/v0.12.0...v0.13.0) (2026-12-07)


### Added

* the API roles' connection limits are deploy-time settings ([#168](https://github.com/mavrovde/viafrei-database/issues/168)) ([0c1083a](https://github.com/mavrovde/viafrei-database/commit/0c1083a550323497724681bb9373703a33cfcf19))


### Dependencies

* Bump minimatch from 11.0.9 to 11.0.10 ([#158](https://github.com/mavrovde/viafrei-database/issues/158)) ([eac821b](https://github.com/mavrovde/viafrei-database/commit/eac821b5ec1e77962b2abb31375cd8460e94eda1))
* Bump the dev-tooling group with 5 updates ([#167](https://github.com/mavrovde/viafrei-database/issues/167)) ([aba2d54](https://github.com/mavrovde/viafrei-database/commit/aba2d54d275b3a9feab169e03221d8b06b717e7d))


### Build and CI

* Bump github/codeql-action/upload-sarif from 4.39.4 to 4.39.5 ([#165](https://github.com/mavrovde/viafrei-database/issues/165)) ([354878e](https://github.com/mavrovde/viafrei-database/commit/354878ec3da69dc6c44323d84bf0c854b7919059))

## [0.12.0](https://github.com/mavrovde/viafrei-database/compare/v0.11.0...v0.12.0) (2026-12-06)


### Added

* migration 0372, lez_list_entries carries the curated zone, excluded and to-verify texts ([#159](https://github.com/mavrovde/viafrei-database/issues/159)) ([3596bc2](https://github.com/mavrovde/viafrei-database/commit/3596bc2a7d913b7a3207737931ebed3673783891))

## [0.11.0](https://github.com/mavrovde/viafrei-database/compare/v0.10.0...v0.11.0) (2026-12-06)


### Added

* migration 0371, api_reader reads the map streets and the towns' websites ([#157](https://github.com/mavrovde/viafrei-database/issues/157)) ([3b850e2](https://github.com/mavrovde/viafrei-database/commit/3b850e2579fc3f61901b688c5cf0f169b40e2d73))


### Fixed

* **ci:** main is green again: the image pins busybox 1.37.0-r32 (CVE-2026-140044), and the 0358 backfill test plants rows on a day of its own ([#154](https://github.com/mavrovde/viafrei-database/issues/154)) ([f164797](https://github.com/mavrovde/viafrei-database/commit/f164797f2eebfc5046a767260eb7cb4cce163124))


### Dependencies

* Bump cross-spawn from 7.0.6 to 7.1.2 ([#147](https://github.com/mavrovde/viafrei-database/issues/147)) ([25188f8](https://github.com/mavrovde/viafrei-database/commit/25188f863da3684bba22c3fe47bfd1beeda62dd6))

## [0.10.0](https://github.com/mavrovde/viafrei-database/compare/v0.9.4...v0.10.0) (2026-12-01)


### Added

* migration 0369, api_reader reads the statement statistics of its own statements ([#146](https://github.com/mavrovde/viafrei-database/issues/146)) ([68f3c59](https://github.com/mavrovde/viafrei-database/commit/68f3c59e47a65081a545749705b7a61c309e2683))
* migration 0370, api_reader reads the place slugs and only the charging rows of the page lists ([#148](https://github.com/mavrovde/viafrei-database/issues/148)) ([34df214](https://github.com/mavrovde/viafrei-database/commit/34df214c9ec484187c500a96669d2415f5e6b27e))


### Fixed

* **coverage-schema:** the service's sessions end before the forced drop of the scratch database ([#142](https://github.com/mavrovde/viafrei-database/issues/142)) ([500f2c6](https://github.com/mavrovde/viafrei-database/commit/500f2c65389043f065b56b72881f3405f2ca56e9))


### Dependencies

* CodeQL together, Node 26.13.1, OpenSSL 3.5.10 in the runtime image ([#145](https://github.com/mavrovde/viafrei-database/issues/145)) ([99e9cd7](https://github.com/mavrovde/viafrei-database/commit/99e9cd7ef265c9a42dfd9062fb57a09c9a15b4fd))

## [0.9.4](https://github.com/mavrovde/viafrei-database/compare/v0.9.3...v0.9.4) (2026-11-30)


### Fixed

* the v0.9.3 survivors are killed at any hour, and the newest deltaPull status tick per charging point ([#140](https://github.com/mavrovde/viafrei-database/issues/140)) ([f7767aa](https://github.com/mavrovde/viafrei-database/commit/f7767aa406aaa817f0e5ed14cec55ba4096f74c8))

## [0.9.3](https://github.com/mavrovde/viafrei-database/compare/v0.9.2...v0.9.3) (2026-11-30)


### Changed

* SIRI calls by line index; the route Kreise and stop modes views build faster with the same rows ([#123](https://github.com/mavrovde/viafrei-database/issues/123)) ([#138](https://github.com/mavrovde/viafrei-database/issues/138)) ([ac37692](https://github.com/mavrovde/viafrei-database/commit/ac3769248209d611a8c8abd84e488ca51736ad1c))

## [0.9.2](https://github.com/mavrovde/viafrei-database/compare/v0.9.1...v0.9.2) (2026-11-29)


### Fixed

* stops_live carries search_fold (0364) ([#130](https://github.com/mavrovde/viafrei-database/issues/130)) ([5fdd73b](https://github.com/mavrovde/viafrei-database/commit/5fdd73bf9904b5fc84e108abac4b8c00027a82ff))

## [0.9.1](https://github.com/mavrovde/viafrei-database/compare/v0.9.0...v0.9.1) (2026-11-29)


### Fixed

* **release:** 36 mutation shards on measured costs, so each fits its 15-minute job ([#128](https://github.com/mavrovde/viafrei-database/issues/128)) ([bcf085c](https://github.com/mavrovde/viafrei-database/commit/bcf085cd458cd3ddbf5fa750d0d208518dc77f24))

## [0.9.0](https://github.com/mavrovde/viafrei-database/compare/v0.8.1...v0.9.0) (2026-11-29)


### Added

* migrations 0357-0363 (GTFS refresh statistics, typed Autobahn payload fields, stops.search_fold, a status row for every loaded family, contract bigrams, control.family_holdings kept by the loaders) ([afdb8b5](https://github.com/mavrovde/viafrei-database/commit/afdb8b5b2663b0e8f6f633e2ae2a4d7ad3919289))


### Fixed

* 0358 keeps the pinned search_path of autobahn_events_reset_derived ([afdb8b5](https://github.com/mavrovde/viafrei-database/commit/afdb8b5b2663b0e8f6f633e2ae2a4d7ad3919289))

## [0.8.1](https://github.com/mavrovde/viafrei-database/compare/v0.8.0...v0.8.1) (2026-11-28)


### Changed

* the newest status of each charging point and feed (0354-0355), the unused osm_streets_geom_open dropped (0356) ([#124](https://github.com/mavrovde/viafrei-database/issues/124)) ([ef87774](https://github.com/mavrovde/viafrei-database/commit/ef87774a5c7a82efeebe36c5448d04d26e9718ef))

## [0.8.0](https://github.com/mavrovde/viafrei-database/compare/v0.7.0...v0.8.0) (2026-11-25)


### Added

* migrations 0352-0353, production's hand changes of 2026-11-21 (vbb feed_ts index, digest random_page_cost) ([#120](https://github.com/mavrovde/viafrei-database/issues/120)) ([31833ac](https://github.com/mavrovde/viafrei-database/commit/31833ac97fadac8dea0a10dcc2737a38f66c70b9))

## [0.7.0](https://github.com/mavrovde/viafrei-database/compare/v0.6.1...v0.7.0) (2026-11-25)


### Added

* migrations 0347-0351 (api_reader grants, car-park notes, charging register, road-event entry records) ([#118](https://github.com/mavrovde/viafrei-database/issues/118)) ([8b87052](https://github.com/mavrovde/viafrei-database/commit/8b87052c710a3d9e32eb51b230f9a9cee54677be))

## [0.6.1](https://github.com/mavrovde/viafrei-database/compare/v0.6.0...v0.6.1) (2026-11-25)


### Changed

* **index:** road_events_open_geom, a GiST index on the open road events (0346) ([#116](https://github.com/mavrovde/viafrei-database/issues/116)) ([e610575](https://github.com/mavrovde/viafrei-database/commit/e610575020351fdf4c0fb31a6ca7096fc832f2c4))

## [0.6.0](https://github.com/mavrovde/viafrei-database/compare/v0.5.3...v0.6.0) (2026-11-24)


### Added

* **grants:** api_reader reads the seven relations and the function today's MCP answers use (0345) ([#115](https://github.com/mavrovde/viafrei-database/issues/115)) ([4fe1028](https://github.com/mavrovde/viafrei-database/commit/4fe1028b2ee9b208fdb85aa244ce8be6fa3908c8))


### Fixed

* **db:** the SIRI latest table keeps half of every page free, so a delay update stays HOT (0344) ([#113](https://github.com/mavrovde/viafrei-database/issues/113)) ([dea6c17](https://github.com/mavrovde/viafrei-database/commit/dea6c1750b31e8e79e71291d025ab1edab4e38a8))

## [0.5.3](https://github.com/mavrovde/viafrei-database/compare/v0.5.2...v0.5.3) (2026-11-24)


### Fixed

* **db:** register rows for hydrogen, Flix and city roads feeds; Trip Updates in transit (0342, 0343) ([#111](https://github.com/mavrovde/viafrei-database/issues/111)) ([da49361](https://github.com/mavrovde/viafrei-database/commit/da49361d9948909ce406ee7b1f718bfa7ee38579))

## [0.5.2](https://github.com/mavrovde/viafrei-database/compare/v0.5.1...v0.5.2) (2026-11-24)


### Changed

* **db:** 0340 drops the SIRI ET latest _next index, 0341 builds stop_times_stop again ([#107](https://github.com/mavrovde/viafrei-database/issues/107)) ([8be8ecb](https://github.com/mavrovde/viafrei-database/commit/8be8ecbe02ec69d49f2edd3800cc53aeac705558))

## [0.5.1](https://github.com/mavrovde/viafrei-database/compare/v0.5.0...v0.5.1) (2026-11-24)


### Fixed

* **0339:** every SECURITY DEFINER and trigger function pins a search_path naming pg_temp; archived autobahn_events days restore again ([#105](https://github.com/mavrovde/viafrei-database/issues/105)) ([2b29aad](https://github.com/mavrovde/viafrei-database/commit/2b29aad23d43fcc7edfacfa88282e1258ad27006))

## [0.5.0](https://github.com/mavrovde/viafrei-database/compare/v0.4.5...v0.5.0) (2026-11-23)


### Added

* **db:** 0336 grants api_reader the base tables the contract views read ([#101](https://github.com/mavrovde/viafrei-database/issues/101)) ([f55a088](https://github.com/mavrovde/viafrei-database/commit/f55a0880b948294a46074a164589ce23ab8400be))


### Changed

* **api:** 0337 the indexes of the API's reads on the platform's tables, and api_reader's data_status read ([#103](https://github.com/mavrovde/viafrei-database/issues/103)) ([d922963](https://github.com/mavrovde/viafrei-database/commit/d9229635c7ccd51fb1e9ba869db537912294aba7))
* **api:** 0338 stores a road event's Land at write time, and indexes the energy summary's point count ([#104](https://github.com/mavrovde/viafrei-database/issues/104)) ([11542e6](https://github.com/mavrovde/viafrei-database/commit/11542e6d6325c09adbe8e5f5c10bdc04d63d9472))

## [0.4.5](https://github.com/mavrovde/viafrei-database/compare/v0.4.4...v0.4.5) (2026-11-23)


### Fixed

* **db:** 0335 lets viafrei_mcp read traffic_count_sites_live and gives road_events_current entry_static ([#99](https://github.com/mavrovde/viafrei-database/issues/99)) ([e338b4b](https://github.com/mavrovde/viafrei-database/commit/e338b4b1d3881ab5e60d4b6de7f207808c99e1d3))

## [0.4.4](https://github.com/mavrovde/viafrei-database/compare/v0.4.3...v0.4.4) (2026-11-23)


### Changed

* **charging:** 0331 stores the twin claims at write time ([c3be36e](https://github.com/mavrovde/viafrei-database/commit/c3be36e523155fa33b2085f7a88adb3decb553f6))
* **db:** 0332 gives the planner the EVSE expression statistics, the lorry contract geography indexes, drops two unused SIRI ET stop indexes, and adds the traffic_count_sites_live view read by viafrei_digest ([c3be36e](https://github.com/mavrovde/viafrei-database/commit/c3be36e523155fa33b2085f7a88adb3decb553f6))
* **db:** 0333 sets autovacuum and autoanalyze for the small hot state tables ([c3be36e](https://github.com/mavrovde/viafrei-database/commit/c3be36e523155fa33b2085f7a88adb3decb553f6))
* **db:** 0334 keys parking_occupancy_sid by the facility sid and observation time ([c3be36e](https://github.com/mavrovde/viafrei-database/commit/c3be36e523155fa33b2085f7a88adb3decb553f6))
* **db:** the road readers' per-row values stored, a single-pass validity parse (0330) ([#93](https://github.com/mavrovde/viafrei-database/issues/93)) ([70b694a](https://github.com/mavrovde/viafrei-database/commit/70b694affdc16cdc17b97e3a20ca505a13b8abec))

## [0.4.3](https://github.com/mavrovde/viafrei-database/compare/v0.4.2...v0.4.3) (2026-11-22)


### Changed

* **db:** a German-only weather view and analysed autobahn_events days (0328, 0329) ([#92](https://github.com/mavrovde/viafrei-database/issues/92)) ([a3eec0c](https://github.com/mavrovde/viafrei-database/commit/a3eec0c6cf581dd168d7046f45d12f7bca3572b8))
* **db:** index the live VBN Connect stops by position (0327) ([#90](https://github.com/mavrovde/viafrei-database/issues/90)) ([e67767f](https://github.com/mavrovde/viafrei-database/commit/e67767f8132207cedcf66b505cc41cbec91371d9))

## [0.4.2](https://github.com/mavrovde/viafrei-database/compare/v0.4.1...v0.4.2) (2026-11-22)


### Build and CI

* **release:** twenty mutation shards, each planning 8 of its 15 minutes ([#82](https://github.com/mavrovde/viafrei-database/issues/82)) ([ec4ffbd](https://github.com/mavrovde/viafrei-database/commit/ec4ffbdadf26e81817f7fec195a040f337f74239))

## [0.4.1](https://github.com/mavrovde/viafrei-database/compare/v0.4.0...v0.4.1) (2026-11-22)


### Changed

* **db:** 0323-0326, production's hand changes and the charging twin pairs ([#70](https://github.com/mavrovde/viafrei-database/issues/70)) ([9262270](https://github.com/mavrovde/viafrei-database/commit/92622705e3a8f77c235dce786ad870bc52e032fd))

## [0.4.0](https://github.com/mavrovde/viafrei-database/compare/v0.3.4...v0.4.0) (2026-11-20)


### Added

* the database owns its maintenance (0322, partitions retain, reclaim) ([#60](https://github.com/mavrovde/viafrei-database/issues/60)) ([09c1af4](https://github.com/mavrovde/viafrei-database/commit/09c1af43376898cac4991ff3b08f4017c9959094))


### Changed

* **db:** production's 2026-11-19 hand changes as migrations 0319-0321 (GiST, lz4, role memory) ([#58](https://github.com/mavrovde/viafrei-database/issues/58)) ([134c816](https://github.com/mavrovde/viafrei-database/commit/134c816e84f82f859b9a8e567fa1d03548b97c8c))


### Dependencies

* Bump minimatch, eslint and typescript-eslint ([#42](https://github.com/mavrovde/viafrei-database/issues/42)) ([2400c2c](https://github.com/mavrovde/viafrei-database/commit/2400c2c733d793d372ec1c02a076a766760a820e))

## [0.3.4](https://github.com/mavrovde/viafrei-database/compare/v0.3.3...v0.3.4) (2026-11-19)


### Changed

* **db:** feed_ts index on vrn_transit_delays for the freshness probe ([#56](https://github.com/mavrovde/viafrei-database/issues/56)) ([12dfb5e](https://github.com/mavrovde/viafrei-database/commit/12dfb5e72169f001f353146357e98260a2f3789b))
* **db:** indexes for the open road-events read and the station-facilities location read ([#54](https://github.com/mavrovde/viafrei-database/issues/54)) ([84c0d05](https://github.com/mavrovde/viafrei-database/commit/84c0d057bd0846c86cbed6c1a21e816c58731efe))

## [0.3.3](https://github.com/mavrovde/viafrei-database/compare/v0.3.2...v0.3.3) (2026-11-18)


### Changed

* **contract:** station_facility looks a stop place up by an index range, road computes no shape a read does not ask for ([#49](https://github.com/mavrovde/viafrei-database/issues/49)) ([#50](https://github.com/mavrovde/viafrei-database/issues/50)) ([3315bee](https://github.com/mavrovde/viafrei-database/commit/3315bee39ace24b137ee1eb5981e177041a24824))

## [0.3.2](https://github.com/mavrovde/viafrei-database/compare/v0.3.1...v0.3.2) (2026-11-18)

0.3.1 was tagged but never published: its mutation check ran out of its 120 minutes on both attempts on slow runners (765 and then 790 of its 812 mutants killed, none surviving, when it stopped), so no 0.3.1 image exists. 0.3.2 is the first published release of everything listed under 0.3.1 and 0.3.0 below, and its mutation check runs in 4 parallel shards over 817 mutants (#45).

### Build and CI

* the mutation check runs in 4 parallel shards ([#46](https://github.com/mavrovde/viafrei-database/issues/46)) ([165f800](https://github.com/mavrovde/viafrei-database/commit/165f800b85aca9164c90a80c43d86d57dd977e36))

## [0.3.1](https://github.com/mavrovde/viafrei-database/compare/v0.3.0...v0.3.1) (2026-11-17)

0.3.0 was tagged but never published: its release job stopped on two surviving mutants, so no 0.3.0 image exists. 0.3.1 is the first published release of everything listed under 0.3.0 below, including the 0315 checks on the refresh requests (#41: anchor ids, the source list, and requested_by site, mcp or dev).

### Fixed

* the two mutants v0.3.0's release left alive are killed or removed ([#43](https://github.com/mavrovde/viafrei-database/issues/43)) ([40090d7](https://github.com/mavrovde/viafrei-database/commit/40090d7a85a5bf9117f39bf19e024ac0217f59c7))

## [0.3.0](https://github.com/mavrovde/viafrei-database/compare/v0.2.0...v0.3.0) (2026-11-17)


### Added

* every contract view reads the platform's tables and appends a licence envelope to each row (source_ref, source_refs, display_class, audience, confidentiality, terms gate, hold) (0312) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* schema live, the on-demand refresh requests the API records and the live ingestor claims and settles, with its own role viafrei_live_ingestor; public ids only, kept 30 days (0315) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* test-fixtures seed FILE writes contract.* inserts to the platform tables, so a consumer seeds its tests through this image ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* the indexes the API's reads of the contract views need, built concurrently (0313) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* the schema head moves from 0306 to 0315 (nine migrations, 0307 to 0315) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* the source register, the curated driving rules with the low-emission zones, and the message coverage as data (0309 to 0311) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* train board ticks, domains.train_board_departures, day-partitioned and kept 14 days, and contract.train_board, each station's newest fetch (0314) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* viafrei-api's access store, schema access, and its writer role api_access (0308) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))
* viafrei-api's read contract, schema contract version 0.3, and its read-only role api_reader (0307) ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))


### Fixed

* an existing API role with other attributes or a membership stops the migration before anything of it is applied ([c5018a9](https://github.com/mavrovde/viafrei-database/commit/c5018a91df042dda004463b9ff3b5e07fdf7fb50))


### Build and CI

* Snyk runs weekly on main and once per release, before publish ([#37](https://github.com/mavrovde/viafrei-database/issues/37)) ([78b1f31](https://github.com/mavrovde/viafrei-database/commit/78b1f319a71d1d88674e471e6ccbfe833d781b51))

## [0.2.0](https://github.com/mavrovde/viafrei-database/compare/v0.1.1...v0.2.0) (2026-11-15)


### Added

* a partial GiST index over the open weather warnings' planar area, built concurrently outside a transaction (0294) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* a schema coverage gate: every function, trigger, view, constraint, policy, grant, role and partition rule is proved by a test here ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* domain tables for charging points, charging point status and hydrogen stations, road events, parking facilities and occupancy, weather warnings and road weather, road context features and webcams (0295 to 0301) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* lint rule 6: from 0294, a migration that indexes or alters a table it did not create sets lock_timeout first, and migrate retries a lock timeout (55P03) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* migrate applies the role settings to every database it migrates and exits 1 when they cannot be applied ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* new verbs and flags: partitions ensure --days-back and --from, roles passwords, and test-fixtures install behind VF_TEST_FIXTURES=1 ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* NOT NULL on the 20 domain columns a source must fill, and non-empty for the 17 text ones (0302) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* past daily partitions on demand, tick BRIN indexes and a partition retention row for every tick table (0304, 0305) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* road works carries the reader columns (0298) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* the schema head moves from 0293 to 0306 (thirteen migrations, 0294 to 0306) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))
* the schema's object comments, carried into every migrated database (0303) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))


### Fixed

* the feed state fold counts every finished change (0306) ([7401cf6](https://github.com/mavrovde/viafrei-database/commit/7401cf693b0154d1ec7ccf9203b5d896183b1625))


### Build and CI

* build the release pull request only once the released version is tagged ([#13](https://github.com/mavrovde/viafrei-database/issues/13)) ([a92153a](https://github.com/mavrovde/viafrei-database/commit/a92153ab94e714ab1a4f49918914335d610d84a4))
* Scorecard runs weekly and on a branch-protection change, no longer on every push to main ([e09ee5f](https://github.com/mavrovde/viafrei-database/commit/e09ee5f7f949a5cb3d3a5f2efd089e25eb29abf9))
* the full mutation run is one pre-release job, and publish waits for it ([#36](https://github.com/mavrovde/viafrei-database/issues/36)) ([0d78599](https://github.com/mavrovde/viafrei-database/commit/0d7859913aaa795a80dd20ba910c1e995c283e0e))

## [0.1.1](https://github.com/mavrovde/viafrei-database/compare/v0.1.0...v0.1.1) (2026-11-13)


### Dependencies

* Bump typescript from 5.9.3 to 6.0.3 in the dev-tooling group ([#9](https://github.com/mavrovde/viafrei-database/issues/9)) ([3c099ff](https://github.com/mavrovde/viafrei-database/commit/3c099ff8eedf9011955c929cb6cdf5c1bdd40177))


### Build and CI

* release with release-please; the release workflow is started on the tag ([#10](https://github.com/mavrovde/viafrei-database/issues/10)) ([bafa043](https://github.com/mavrovde/viafrei-database/commit/bafa043997148061970cca404a89700ffcb5c6d3))

## [0.1.0] - 2026-11-13

The first public version.

### Added

- **The schema at version 0293, as one baseline.** `db/baseline/0293_baseline.sql`
  builds on an empty database (a plain `create database` on PostgreSQL 16
  with PostGIS 3.4 installed) what migrations 0001..0293 build, privileges
  included, and `db/baseline/ledger.tsv` records every version it
  stands for with its original name and SHA-256. On an empty database
  `migrate` applies the baseline and writes all 293 ledger rows in one
  transaction; a database that already holds them with equal checksums skips
  it.
- **Migration 0293, neutral texts.** The error hints, exception messages and
  run notes of eleven functions, and the notes of the two timetable feeds,
  say what they mean on their own. No behaviour changes. The file is carried
  beside the baseline, so a database at 0292 applies it and reaches the same
  ledger as an empty one.
- **The service.** One image, one long-lived `serve` process: it migrates
  under an advisory lock, creates the tick tables' daily partitions ahead,
  applies the service-role passwords, answers `/healthz` and `/ready` on 8080,
  and, when `DB_HOST` is set, serves a read-only diagnostics page with four
  safe, signed-in actions on 8090.
- **The commands.** `serve`, `migrate [--dry-run]`, `partitions ensure`,
  `check`, `head`, `status`, `analyze <table>`, `lint`, `export-migrations`,
  `version` and `ledger-compare`, each described in the README.
- **The release path.** An image is published to GHCR only from an annotated
  `vX.Y.Z` tag on `main` whose version equals `package.json` and whose CI
  and Security workflows concluded successfully. It is built for `linux/amd64` and `linux/arm64`, signed with cosign
  (keyless), attested with build provenance and an SPDX SBOM, pushed by
  digest, then pulled, verified and probed before any tag points at it.
- **The checks.** Lint (actionlint with shellcheck over the workflows
  included), unit tests, the migration lint, an integration test from an
  empty database to head under a coverage gate, the image build with a Trivy
  scan and a hardened start (the image ships no npm or npx), CodeQL,
  dependency review, gitleaks, a DAST run with OWASP ZAP, and the OpenSSF
  Scorecard.
- **The toolchain.** The image and CI run Node 26.13.0, the tests run on
  vitest 5.1.0, and the release and code-scanning steps use
  docker/login-action 4.8.0, sigstore/cosign-installer 4.1.3 and the CodeQL
  actions 4.39.3.
