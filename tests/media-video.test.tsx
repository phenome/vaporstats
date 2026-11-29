import { afterEach, expect, test } from "bun:test";
import { unlink } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { parseHTML } from "linkedom";
import { MediaSources } from "../src/components/media-sources";
import { getMediaSources } from "../src/lib/media-discovery";
import { getMediaOverview } from "../src/lib/media-overview";
import { authorizeMediaProcessing } from "../src/lib/media-processing";
import { changeMediaWatch, PREVIEW_CEILING } from "../src/lib/media-watchlist";
import { approvedGameSpotVideos, readGameSpotCaptions } from "../src/lib/media-video";
import { openTestDatabase } from "./support/db";
import { CYBERPUNK, GAME_NAMES, controlledOpenRouterApi, controlledTavilyApi, discoveryArticleHtml, emptySynthesisSelection, insertCompletedRun, mediaObservation, mediaTickFetch, runMediaTick, synthesisEvidence, synthesisSelectionId } from "./support/media";

const APPID = 3714800;
const TITLE = "Warlock: Dungeons & Dragons";
const URL = "https://www.youtube.com/watch?v=aemQLUwnw7I";
const VIDEO = {
  id: "aemQLUwnw7I",
  channelId: "UCbu2SsF-Or3Rsn3NxqODImw",
  title: `${TITLE} developer interview`,
  developer: "Invoke",
  publishedOn: "2026-08-26",
  language: "en",
};
const QUOTE = "We want magic to help you explore the world beyond combat.";
const HOST_QUOTE = "Invoke told us that spells can open every door in the game.";
const UNLABELED_QUOTE = "There will also be a competitive mode.";
const DEVELOPER_EVIDENCE = { scope: "developer statement", attribution: "Invoke" };
function magicObservation(appid: number) {
  return { ...mediaObservation(appid, "magic", "finding", "Invoke plans to make spells useful during exploration.", QUOTE),
    previewEvidence: { ...DEVELOPER_EVIDENCE, attribution: "Developer" } };
}

const CAPTIONS = `WEBVTT

00:00.000 --> 00:04.000 align:start
<v Developer>We want magic to help you</v>

00:04.000 --> 00:06.000
<v Developer>We want magic to help you <00:05.000><c>explore the world beyond combat.</c></v>

00:06.000 --> 00:09.000
[Interviewer] ${HOST_QUOTE} [music]
[Invoke] The prototype lets you choose spells to open routes through the environment. We are still developing that feature.

00:09.000 --> 00:12.000
${UNLABELED_QUOTE}

NOTE This comment must not become evidence.
`;

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

function environment(name: string, value?: string) {
  const old = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  cleanups.push(() => {
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  });
}

async function fixture(watched = true, outlet?: (url: string) => Response | undefined, appid = APPID, title = TITLE) {
  const database = openTestDatabase("vaporstats-video-");
  cleanups.push(database.cleanup);
  environment("RECEPTION_ARTIFACT_DIR", database.directory);
  environment("MEDIA_OVERVIEW_PUBLIC", "true");
  database.native.prepare("INSERT INTO apps (appid, name, slug, type, release_status) VALUES (?, ?, 'warlock', 'game', 'upcoming')")
    .run(appid, title);
  if (watched) expect((await changeMediaWatch(database.db, "watch", String(appid), new Date("2026-11-28T05:00:00Z"))).status).toBe(200);
  await Bun.write(`${database.directory}/${appid}.json`, JSON.stringify([{ ...VIDEO, title: `${title} developer interview` }]));
  await Bun.write(`${database.directory}/${VIDEO.id}.en.vtt`, CAPTIONS);
  const tavily = controlledTavilyApi({ [appid]: title });
  tavily.results = () => [];
  const openRouter = controlledOpenRouterApi();
  const apis = { tavily, openRouter };
  const requests: string[] = [];
  const fetchFixture = mediaTickFetch(apis, [], outlet);
  const customFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(input));
    return fetchFixture(input, init);
  }) as typeof fetch;
  const tick = async (at = "2026-11-28T06:00:00Z", automatic = true, paidSubmissionsPerTick?: number) => {
    const result = await runMediaTick(database, apis, at, { mediaAutomaticIngestion: automatic, paidSubmissionsPerTick, customFetch });
    expect(result.status).toBe("completed");
    expect(result.mediaError).toBeUndefined();
    expect(result.mediaDiscovery?.status).not.toBe("failed");
    return result;
  };
  return Object.assign(database, { tick, tavily, openRouter, requests });
}

test("an approved caption-only Warlock interview is extracted and cited under GameSpot despite its website denial", async () => {
  const { db, native, directory, tick, tavily, openRouter, requests } = await fixture();
  environment("MEDIA_GAMESPOT_CAPTION_DIRECTORY", directory);
  await Bun.write(`${directory}/${APPID}.json`, JSON.stringify([{ ...VIDEO, language: "en-US" }, VIDEO]));
  native.prepare(`INSERT INTO media_discovery_attempts (appid, outlet, pass, day, kind, url, succeeded, status_code, attempted_at)
    VALUES (?, 'GameSpot', 'preview', '2026-11-27', 'fetch', 'https://www.gamespot.com/articles/blocked', 0, 403, '2026-11-27T06:00:00Z')`).run(APPID);
  openRouter.onChat = ({ stage, body }) => {
    if (stage === "extraction") {
      expect(body.messages[0]!.content).toContain("Attribute plans and design statements to the developer");
      const prompt = body.messages[1]!.content;
      expect(prompt).toContain('"developer":"Invoke"');
      expect(prompt).toContain(`[Developer] ${QUOTE}\n[Interviewer] ${HOST_QUOTE}\n[Invoke] The prototype`);
      expect(prompt).not.toContain("We want magic to help you We want magic");
      expect(prompt).not.toContain("[music]");
      expect(prompt).not.toContain("This comment must not become evidence.");
      openRouter.output("extraction", {
        observations: [
          magicObservation(APPID),
          { ...mediaObservation(APPID, "quality", "pro", "Magic feels great to use.", QUOTE), previewEvidence: magicObservation(APPID).previewEvidence },
          { ...mediaObservation(APPID, "prototype", "finding", "Invoke said spells can open routes.", "[Invoke] The prototype lets you choose spells to open routes through the environment."), previewEvidence: DEVELOPER_EVIDENCE },
          mediaObservation(APPID, "missing-speaker", "finding", QUOTE, QUOTE),
          { ...mediaObservation(APPID, "host-mention", "finding", HOST_QUOTE, HOST_QUOTE), previewEvidence: DEVELOPER_EVIDENCE },
          { ...mediaObservation(APPID, "host", "finding", HOST_QUOTE, HOST_QUOTE), previewEvidence: { ...DEVELOPER_EVIDENCE, attribution: "Interviewer" } },
          { ...mediaObservation(APPID, "unlabeled", "finding", UNLABELED_QUOTE, UNLABELED_QUOTE), previewEvidence: DEVELOPER_EVIDENCE },
          { ...mediaObservation(APPID, "cross-turn", "finding", HOST_QUOTE, `${QUOTE} [Interviewer] ${HOST_QUOTE}`), previewEvidence: magicObservation(APPID).previewEvidence },
        ],
      });
      return;
    }
    expect(body.messages[0]!.content).toContain("use the per-observation previewEvidence attribution");
    const sources = synthesisEvidence(body);
    const interview = sources.find(({ sourceUrl }) => sourceUrl === URL)!;
    expect(interview.extraction.observations).toEqual(["magic", "prototype"].map((id) =>
      expect.objectContaining({ id, previewScope: "developer statement", previewEvidence: DEVELOPER_EVIDENCE })));
    openRouter.output("synthesis", {
      ...emptySynthesisSelection(sources),
      statements: [
        { text: "In a developer interview, Invoke said it plans to make spells useful during exploration.", observationIds: [synthesisSelectionId(interview, "magic")] },
        { text: "In a developer interview, spells open routes.", observationIds: [synthesisSelectionId(interview, "prototype")] },
        { text: "GameSpot said spells can open routes in the game by Invoke.", observationIds: [synthesisSelectionId(interview, "prototype")] },
      ],
    });
  };

  const discovery = (await tick(undefined, true, 1)).mediaDiscovery;
  expect(discovery?.issued.articles).toBe(1);
  expect(discovery?.summary.discovered).toBe(1);
  const extraction = native.query<{ output_json: string }, []>("SELECT output_json FROM media_article_extractions").get()!.output_json;
  const stored = JSON.parse(extraction);
  expect(stored.observations).toEqual(["magic", "prototype"].map((id) =>
    expect.objectContaining({ id, previewEvidence: DEVELOPER_EVIDENCE })));
  // Older output can lack claim attribution or carry an unsupported speaker.
  const retained = [{ ...stored.observations[0], id: "old-untagged", previewEvidence: undefined },
    { ...stored.observations[0], id: "old-wrong", previewEvidence: { ...DEVELOPER_EVIDENCE, attribution: "Interviewer" } }];
  native.prepare("UPDATE media_article_extractions SET output_json = ?").run(JSON.stringify({
    ...stored, observations: [...stored.observations, ...retained],
  }));
  await tick("2026-11-28T06:15:00Z");
  expect((await tick("2026-12-29T06:00:00Z")).mediaDiscovery?.issued.articles).toBe(0);
  expect(requests.some((url) => /youtube\.com|gamespot\.com/.test(url))).toBe(false);
  expect(openRouter.requests.filter(({ stage }) => stage === "extraction")).toHaveLength(1);
  expect(tavily.requests.every(({ body }) => !JSON.stringify(body).includes("gamespot.com"))).toBe(true);
  expect(native.query("SELECT url FROM media_discovery_attempts WHERE outlet = 'GameSpot'").all())
    .toEqual([{ url: "https://www.gamespot.com/articles/blocked" }]);
  const persisted = native.query("SELECT original_url, processing_content FROM media_sources").all();
  expect(persisted).toEqual([{ original_url: URL, processing_content: null }]);
  expect(extraction).toContain("Invoke plans to make spells useful during exploration.");
  expect(extraction).not.toContain(QUOTE);
  expect(extraction).not.toContain("Magic feels great");
  expect(extraction).not.toContain("We are still developing that feature.");
  const overview = native.query<{ output_json: string }, []>("SELECT output_json FROM media_game_overviews WHERE active = 1").get()!.output_json;
  expect(overview).toContain(URL);
  expect(overview).toContain("Invoke said it plans");
  expect(JSON.parse(overview).statements).toHaveLength(1);
  expect(JSON.parse(overview).observationOmissions).toEqual(expect.arrayContaining([
    expect.objectContaining({ reason: "claim omits its developer attribution" }),
  ]));

  const sources = await getMediaSources(db, APPID);
  expect(sources).toEqual([expect.objectContaining({ originalUrl: URL, outlet: "GameSpot", handsOn: false, affiliation: "Invoke" })]);
  const written = { ...sources[0]!, originalUrl: "https://www.gamespot.com/articles/warlock", title: "Warlock preview" };
  const { document } = parseHTML(renderToStaticMarkup(<MediaSources sources={[written, ...sources]} />));
  const group = document.querySelector("details")!;
  expect(group.querySelector("summary")?.textContent).toContain("GameSpot");
  expect(group.querySelector(`a[href="${URL}"]`)?.parentElement?.textContent).toContain("Developer interview");
  expect(group.querySelector(`a[href="${URL}"]`)?.parentElement?.textContent).toContain("Invoke");
  expect(group.querySelectorAll("a")).toHaveLength(2);
  process.env.MEDIA_OVERVIEW_PUBLIC = "false";
  expect(await getMediaSources(db, APPID)).toEqual([]);
});

test("both the automatic ingestion switch and the explicit caption directory gate video intake", async () => {
  const { db, directory, tick, openRouter } = await fixture();
  environment("MEDIA_GAMESPOT_CAPTION_DIRECTORY", directory);
  await tick("2026-11-28T06:00:00Z", false);
  expect(await getMediaSources(db, APPID)).toEqual([]);
  expect(openRouter.calls).toEqual([]);
  delete process.env.MEDIA_GAMESPOT_CAPTION_DIRECTORY;
  await tick("2026-11-28T06:15:00Z");
  expect(await getMediaSources(db, APPID)).toEqual([]);
});

test("caption intake requires an active preview watch and room under its ceiling", async () => {
  const { db, native, directory, tick, openRouter } = await fixture(false);
  environment("MEDIA_GAMESPOT_CAPTION_DIRECTORY", directory);
  await tick();
  expect(await getMediaSources(db, APPID)).toEqual([]);
  await changeMediaWatch(db, "watch", String(APPID), new Date("2026-11-29T05:00:00Z"));
  native.prepare(`INSERT INTO media_sources (appid, pass, original_url, title, outlet, retrieved_at, type)
    SELECT ?, 'preview', 'https://www.ign.com/articles/old-' || value, 'Warlock preview', 'IGN', '2026-11-27T06:00:00Z', 'preview'
    FROM json_each(?)`).run(APPID, JSON.stringify(Array.from({ length: PREVIEW_CEILING }, (_, i) => i)));
  await tick("2026-11-29T06:00:00Z");
  expect((await getMediaSources(db, APPID)).every(({ outlet }) => outlet === "IGN")).toBe(true);
  expect(openRouter.requests.every(({ body }) => !body.messages.some(({ content }) => content.includes(URL)))).toBe(true);
});

test("an unapproved channel, non-English track, and missing or unusable captions cannot supply evidence", async () => {
  const { db, directory, tick } = await fixture();
  environment("MEDIA_GAMESPOT_CAPTION_DIRECTORY", directory);
  await Bun.write(`${directory}/${APPID}.json`, JSON.stringify([
    { ...VIDEO, channelId: "unverified" },
    { ...VIDEO, language: "fr" },
    { ...VIDEO, id: VIDEO.id + "\n" },
    { ...VIDEO, id: VIDEO.id + "&t=60" },
    { ...VIDEO, language: "en-US" },
    VIDEO,
  ]));
  const approved = await approvedGameSpotVideos(directory, APPID);
  expect(approved.map(({ language }) => language)).toEqual(["en-US", "en"]);
  expect(await readGameSpotCaptions(directory, approved[0]!)).toBeNull();
  await Bun.write(`${directory}/${VIDEO.id}.en.vtt`, "WEBVTT\n\n00:00.000 --> 00:04.000\n[music]\n");
  expect(await readGameSpotCaptions(directory, approved[1]!)).toBeNull();
  await tick();
  expect(await getMediaSources(db, APPID)).toEqual([]);
});

test("rolling captions keep repeated words across speakers and leave inline bracket mentions unattributed", async () => {
  const { directory } = await fixture();
  const repeated = "Spells open doors in this build.";
  const host = "The whole combat system changes after this section, right?";
  await Bun.write(`${directory}/${VIDEO.id}.en.vtt`, `WEBVTT

00:00.000 --> 00:04.000
<v Developer>${repeated}</v>

00:04.000 --> 00:08.000
[Host] ${repeated} [footsteps] I asked [Invoke] ${host}

00:08.000 --> 00:12.000
<v Mira Dane (Developer)>We built different paths through the environment.</v>
`);
  const [video] = await approvedGameSpotVideos(directory, APPID);
  expect(await readGameSpotCaptions(directory, video!)).toBe([
    `[Developer] ${repeated}`,
    `[Host] ${repeated} I asked`,
    host,
    "[Mira Dane (Developer)] We built different paths through the environment.",
  ].join("\n"));
});


test.each(["file removed", "directory unset"])("written coverage publishes and the queued video resumes when captions return (%s)", async (missing) => {
  const appid = CYBERPUNK;
  const title = GAME_NAMES[appid]!;
  const writtenUrl = "https://ign.com/articles/cyberpunk-preview";
  const writtenQuote = "The announcement revealed that the campaign takes place in a city built around a mountain.";
  const fixtureState = await fixture(true, (url) => url === writtenUrl
    ? new Response(discoveryArticleHtml(appid, `${title} Preview`, {
      body: `${writtenQuote} The publisher also detailed the setting and described the project during its official announcement. The preview explains how the city is divided into districts.`,
      author: "IGN journalist",
    }))
    : undefined, appid, title);
  const { directory, tick, openRouter, tavily } = fixtureState;
  tavily.results = ({ domain }) => domain === "ign.com" ? [{ url: writtenUrl }] : [];
  environment("MEDIA_GAMESPOT_CAPTION_DIRECTORY", directory);
  expect((await tick(undefined, true, 0)).mediaDiscovery?.issued.articles).toBe(2);
  const path = `${directory}/${VIDEO.id}.en.vtt`;
  if (missing === "file removed") await unlink(path);
  else delete process.env.MEDIA_GAMESPOT_CAPTION_DIRECTORY;
  openRouter.onChat = ({ stage, body }) => {
    if (stage !== "extraction") return;
    const observation = body.messages[1]!.content.includes(QUOTE)
      ? magicObservation(appid)
      : { ...mediaObservation(appid, "city", "finding", writtenQuote, writtenQuote), previewEvidence: { scope: "announcement" } };
    openRouter.output("extraction", { observations: [observation] });
  };
  const held = await tick("2026-11-28T06:15:00Z");
  expect(held.mediaProcessing?.stopReasons).toContain("approved_captions_unavailable");
  const { native, db } = fixtureState.reopen();
  const videoJob = () => native.query<{ id: number; source_id: number; status: string; error: string | null }, [string]>(`
    SELECT j.id, j.source_id, j.status, j.error FROM media_processing_jobs AS j
    JOIN media_sources AS s ON s.id = j.source_id WHERE s.original_url = ? AND j.stage = 'extraction'`).all(URL);
  const [job] = videoJob();
  const activeOverview = () => native.query<{ output_json: string }, []>("SELECT output_json FROM media_game_overviews WHERE active = 1").get()?.output_json;
  expect(videoJob()).toEqual([{ id: expect.any(Number), source_id: expect.any(Number), status: "queued", error: "approved_captions_unavailable" }]);
  expect(native.query("SELECT 1 FROM media_processing_attempts WHERE job_id = ?").all(job!.id)).toEqual([]);
  const requestsBeforeRestore = openRouter.requests.length;
  expect(openRouter.requests.map(({ stage, urls }) => ({ stage, urls }))).toEqual([
    { stage: "extraction", urls: [] },
    { stage: "synthesis", urls: [writtenUrl] },
  ]);
  expect(activeOverview()).toContain(writtenUrl);
  expect(activeOverview()).not.toContain(URL);
  expect((await tick("2026-11-28T06:30:00Z")).mediaProcessing?.stopReasons).toContain("approved_captions_unavailable");
  expect(openRouter.requests).toHaveLength(requestsBeforeRestore);

  await Bun.write(path, CAPTIONS);
  process.env.MEDIA_GAMESPOT_CAPTION_DIRECTORY = directory;
  expect((await tick("2026-11-28T06:45:00Z")).mediaProcessing?.stopReasons).toEqual([]);
  expect(videoJob()).toEqual([{ ...job!, status: "succeeded", error: null }]);
  expect(openRouter.requests.slice(requestsBeforeRestore).map(({ stage }) => stage)).toEqual(["extraction", "synthesis"]);
  expect(openRouter.requests.at(-1)?.urls).toEqual(expect.arrayContaining([writtenUrl, URL]));
  expect(activeOverview()).toContain(writtenUrl);
  expect(activeOverview()).toContain(URL);

  const correction = insertCompletedRun(native, "initial:captions:unchanged", [appid]);
  await authorizeMediaProcessing(db, correction, { affectedSourceIds: [job!.source_id] });
  await unlink(path);
  await tick("2026-11-28T07:00:00Z");
  expect(videoJob()).toHaveLength(2);
  const requestsBeforeUnchanged = openRouter.requests.length;
  await Bun.write(path, CAPTIONS);
  await tick("2026-11-28T07:15:00Z");
  expect(videoJob()).toEqual([{ ...job!, status: "succeeded", error: null }]);
  expect(openRouter.requests).toHaveLength(requestsBeforeUnchanged);
});


test("a verified English preview video can supply reporting without an interview affiliation", async () => {
  const { db, directory, tick, openRouter } = await fixture();
  environment("MEDIA_GAMESPOT_CAPTION_DIRECTORY", directory);
  const preview = { ...VIDEO, id: "G4Q-WLK0J2Y", developer: null, title: `${TITLE} preview` };
  await Bun.write(`${directory}/${APPID}.json`, JSON.stringify([preview]));
  await Bun.write(`${directory}/${preview.id}.en.vtt`, CAPTIONS);
  await tick();
  expect(await getMediaSources(db, APPID)).toEqual([expect.objectContaining({
    originalUrl: "https://www.youtube.com/watch?v=G4Q-WLK0J2Y", outlet: "GameSpot", affiliation: null, handsOn: false,
  })]);
  const extraction = openRouter.requests.find(({ stage }) => stage === "extraction");
  expect(extraction?.body.messages[0]?.content).toContain("Distinguish the outlet's reporting from developer statements.");
});

test("Warlock preview synthesis serves shared demo evidence and distinct scoped gameplay and story details", async () => {
  // Synthetic article excerpts model the shape of Warlock's public preview coverage.
  const articles = [
    {
      domain: "eurogamer.net",
      url: "https://eurogamer.net/articles/warlock-demo",
      title: `${TITLE} Preview`,
      observations: [
        { ...mediaObservation(APPID, "environment", "finding", "Magic interacts with the environment.", "In the demo, a spell interacted with the environment by moving water."), previewEvidence: { scope: "demo" } },
        { ...mediaObservation(APPID, "lantern", "gameplay", "At Gamescom, thrown lanterns burn brambles.", "The Gamescom demo showed a thrown lantern setting brambles on fire."), previewEvidence: { scope: "demo" } },
      ],
    },
    {
      domain: "gameinformer.com",
      url: "https://gameinformer.com/warlock-reveal",
      title: `${TITLE} Announced`,
      observations: [
        { ...mediaObservation(APPID, "environment", "gameplay", "Spells interact with the surroundings.", "The reveal footage showed magic interacting with the surroundings."), previewEvidence: { scope: "demo" } },
        { ...mediaObservation(APPID, "premise", "storyWorld", "Kaatri makes a pact with Tasha to find a missing person.", "The announcement introduces Kaatri, who makes a pact with Tasha to find a missing person."), previewEvidence: { scope: "announcement" } },
      ],
    },
    {
      domain: "rpgsite.net",
      url: "https://rpgsite.net/warlock-preview",
      title: `${TITLE} Preview`,
      observations: [
        { ...mediaObservation(APPID, "combat", "gameplay", "Kaatri fights with a sword and spells.", "The demo showed Kaatri alternating sword strikes with spells."), previewEvidence: { scope: "demo" } },
        { ...mediaObservation(APPID, "setting", "storyWorld", "Invoke says Kaatri's search takes her to a port town.", "Invoke says Kaatri's search takes her to a port town."), previewEvidence: DEVELOPER_EVIDENCE },
      ],
    },
  ];
  const { db, tick, native, openRouter, tavily, directory } = await fixture(true, (url) => {
    const article = articles.find((entry) => entry.url === url);
    if (article) return new Response(discoveryArticleHtml(APPID, article.title, {
      body: `${TITLE} was presented at Gamescom. ${article.observations.map(({ quote }) => quote).join(" ")}`,
      author: "Fixture journalist",
    }));
  });
  await unlink(`${directory}/${APPID}.json`);
  tavily.results = ({ domain }) => articles.filter((article) => article.domain === domain).map(({ url }) => ({ url }));
  openRouter.onChat = ({ stage, body }) => {
    if (stage === "extraction") {
      const article = articles.find(({ observations }) => body.messages[1]!.content.includes(observations[0]!.quote))!;
      openRouter.output("extraction", { observations: article.observations });
      return;
    }
    expect(body.messages[0]!.content).toContain("read the observations from every article");
    expect(body.messages[0]!.content).toContain("move its successive steps to the relevant topic");
    const sources = synthesisEvidence(body);
    expect(sources).toHaveLength(3);
    const [euro, informer, rpg] = articles.map(({ url }) => sources.find(({ sourceUrl }) => sourceUrl === url)!);
    const euroMagic = synthesisSelectionId(euro!, "environment");
    const revealMagic = synthesisSelectionId(informer!, "environment");
    const premise = synthesisSelectionId(informer!, "premise");
    const combat = synthesisSelectionId(rpg!, "combat");
    const lantern = synthesisSelectionId(euro!, "lantern");
    const setting = synthesisSelectionId(rpg!, "setting");
    const { json_schema: { schema } } = body.response_format as { json_schema: { schema: {
      properties: { categories: { properties: Record<string, { items: { properties: { observationIds: { items: { enum: string[] } } } } }> } };
    } } };
    const topics = schema.properties.categories.properties;
    expect(topics["Gameplay & systems"]!.items.properties.observationIds.items.enum).toEqual(expect.arrayContaining([euroMagic, revealMagic, combat, lantern]));
    expect(topics["Story & world"]!.items.properties.observationIds.items.enum).toEqual(expect.arrayContaining([premise, setting]));
    openRouter.output("synthesis", {
      ...emptySynthesisSelection(sources),
      statements: [
        { text: "The Warlock: Dungeons & Dragons announcement introduces Kaatri, who makes a pact with Tasha to find a missing person.", observationIds: [premise] },
        { text: "The demo showed how magic interacts with the environment.", observationIds: [euroMagic, revealMagic] },
      ],
      categories: {
        "Gameplay & systems": [
          { text: "In the Gamescom demo, thrown lanterns set brambles on fire.", observationIds: [lantern] },
          { text: "In the BlizzCon demo, Kaatri fights with a sword.", observationIds: [combat] },
          { text: "At BlizzCon, the demo showed Kaatri fighting with a sword.", observationIds: [combat] },
          { text: "BlizzCon’s demo showed Kaatri fighting with a sword.", observationIds: [combat] },
          { text: "The demo showed Kaatri alternating sword strikes with spells.", observationIds: [combat] },
          { text: "The demo showed Kaatri making a pact.", observationIds: [premise, revealMagic] },
        ],
        "Story & world": [
          { text: "Invoke says Kaatri's search takes her to a port town.", observationIds: [setting] },
          { text: "In the BlizzCon demo, Kaatri makes a pact.", observationIds: [premise] },
          { text: "The Gamescom demo showed Kaatri in a port town.", observationIds: [setting] },
          { text: "Invoke says Kaatri makes a pact with Tasha.", observationIds: [setting, premise] },
        ],
      },
    });
  };
  await tick();
  const saved = native.query<{ output_json: string }, []>("SELECT output_json FROM media_game_overviews WHERE active = 1").get()!;
  const overview = JSON.parse(saved.output_json);
  expect(overview.observationOmissions).toEqual([
    { section: "Gameplay & systems", reason: "cited observation does not identify the named demonstration" },
    { section: "Gameplay & systems", reason: "cited observation does not identify the named demonstration" },
    { section: "Gameplay & systems", reason: "cited observation does not identify the named demonstration" },
    { section: "Gameplay & systems", reason: "referenced observation has a different evidence category" },
    { section: "Story & world", reason: "claim describes a demonstration outside its evidence scope" },
    { section: "Story & world", reason: "claim describes a demonstration outside its evidence scope" },
    { section: "Story & world", reason: "claim combines different evidence scopes" },
  ]);
  expect(overview.statements.map(({ sourceUrls }: { sourceUrls: string[] }) => [...sourceUrls].sort())).toEqual([
    [articles[1]!.url],
    [articles[0]!.url, articles[1]!.url],
  ]);
  const published = await getMediaOverview(db, APPID);
  expect(published?.composedLead).toBe(true);
  expect(published?.categories.map(({ name, findings }) =>
    [name, findings.map(({ text, sourceUrls }) => [text, sourceUrls])])).toEqual([
    ["Gameplay & systems", [
      ["In the Gamescom demo, thrown lanterns set brambles on fire.", [articles[0]!.url]],
      ["The demo showed Kaatri alternating sword strikes with spells.", [articles[2]!.url]],
    ]],
    ["Story & world", [
      ["Invoke says Kaatri's search takes her to a port town.", [articles[2]!.url]],
    ]],
  ]);
});
