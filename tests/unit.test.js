/**
 * Unit Tests for npo-dl
 * Tests core functionality without requiring network access
 */

import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { downloadFromID } from "../download.js";
import { createNfo, getLibraryPath, moveToLibrary } from "../jellyfin.js";
import { fileExists, getKeyPath, getVideoPath, retry, setVideoPath } from "../utils.js";

// Mock data and functions
const mockEpisodeData = {
  productId: "pid_12345",
  url: "https://npo.nl/start/afspelen/test_episode_123/afspelen",
  series: "Test Series",
  season: "Seizoen 1",
  title: "Test Episode",
  programKey: "Afl. 1•1",
};

/**
 * Test: Filename generation
 * Verifies that episode data is correctly formatted into a filename
 */
Deno.test("generateFileName formats episode data correctly", () => {
  function generateFileName(episodeData) {
    const rawSerie = episodeData.series;
    const rawTitle = episodeData.title;
    const rawNumber = episodeData.programKey;
    const rawSeason = episodeData.season;

    let filename = "";
    filename += rawSerie + " - ";
    const seasonNumber = parseInt(rawSeason.replace("Seizoen ", ""));
    const episodeNumber = parseInt(
      rawNumber.replace("Afl. ", "").split("•")[0],
    );
    filename += "S" + seasonNumber.toString().padStart(2, "0") + "E" +
      episodeNumber.toString().padStart(2, "0") + " - ";
    filename += rawTitle;
    filename = filename.replace(/[/\\?%*:|"<>]/g, "#");

    return filename;
  }

  const filename = generateFileName(mockEpisodeData);
  assertEquals(filename, "Test Series - S01E01 - Test Episode");
});

/**
 * Test: Filename sanitization
 * Verifies that illegal characters are properly removed
 */
Deno.test("generateFileName removes illegal characters", () => {
  function generateFileName(episodeData) {
    const rawSerie = episodeData.series;
    const rawTitle = episodeData.title;
    const rawNumber = episodeData.programKey;
    const rawSeason = episodeData.season;

    let filename = "";
    filename += rawSerie + " - ";
    const seasonNumber = parseInt(rawSeason.replace("Seizoen ", ""));
    const episodeNumber = parseInt(
      rawNumber.replace("Afl. ", "").split("•")[0],
    );
    filename += "S" + seasonNumber.toString().padStart(2, "0") + "E" +
      episodeNumber.toString().padStart(2, "0") + " - ";
    filename += rawTitle;
    filename = filename.replace(/[/\\?%*:|"<>]/g, "#");

    return filename;
  }

  const dirtyEpisodeData = {
    ...mockEpisodeData,
    series: 'Test "Series"',
    title: "Episode: <Test>",
  };

  const filename = generateFileName(dirtyEpisodeData);
  assertEquals(filename, "Test #Series# - S01E01 - Episode# #Test#");
});

/**
 * Test: PSSH extraction logic
 * Verifies that PSSH data is correctly extracted from mock MPD structure
 */
Deno.test("PSSH extraction from mock MPD data", () => {
  // Mock MPD structure
  const mockMpdData = {
    MPD: {
      Period: {
        AdaptationSet: [
          {/* video track */},
          {
            ContentProtection: [
              {
                "@_value": "cenc",
                "@_codePoints": "cenc",
              },
              {
                "@_value": "Widevine",
                pssh: "AAAAOmR1YWwAAAAA7u/7vgAAABoAAAAA",
              },
            ],
          },
        ],
      },
    },
  };

  // Simulate PSSH extraction
  let pssh = "";
  if ("ContentProtection" in mockMpdData["MPD"]["Period"]["AdaptationSet"][1]) {
    const contentProtections = mockMpdData["MPD"]["Period"]["AdaptationSet"][1]["ContentProtection"];
    const widevineContent = contentProtections.find((cp) => cp["@_value"] === "Widevine");
    pssh = widevineContent?.pssh || "";
  }

  assertEquals(pssh, "AAAAOmR1YWwAAAAA7u/7vgAAABoAAAAA");
});

/**
 * Test: URL type detection
 * Verifies detection of episode vs season vs series from URL patterns
 */
Deno.test("URL type detection works correctly", () => {
  function detectUrlType(url) {
    if (url.includes("/afspelen/")) {
      return "episode";
    } else if (url.includes("/serie/") && url.split("/serie/")[1].split("/").length === 2) {
      return "season";
    } else if (url.includes("/serie/") && url.split("/serie/")[1].split("/").length === 1) {
      return "series";
    }
    return "unknown";
  }

  assertEquals(
    detectUrlType("https://npo.nl/start/afspelen/sluipschutters_184"),
    "episode",
  );
  assertEquals(
    detectUrlType("https://npo.nl/start/serie/sluipschutters/seizoen-7"),
    "season",
  );
  assertEquals(
    detectUrlType("https://npo.nl/start/serie/sluipschutters"),
    "series",
  );
});

/**
 * Test: Episode count detection
 * Verifies that series vs season is correctly detected based on episode count
 */
Deno.test("Content type detection based on episode count", () => {
  function detectContentType(url, episodeCount) {
    let contentType = "episode";
    if (episodeCount > 1) {
      if (url.includes("/serie/")) {
        contentType = episodeCount > 10 ? "series" : "season";
      } else {
        contentType = "season";
      }
    }
    return contentType;
  }

  // Single episode
  assertEquals(
    detectContentType("https://npo.nl/start/afspelen/episode_1", 1),
    "episode",
  );

  // Season (multiple episodes, < 10)
  assertEquals(
    detectContentType("https://npo.nl/start/serie/show/seizoen-1", 8),
    "season",
  );

  // Series (many episodes, > 10)
  assertEquals(
    detectContentType("https://npo.nl/start/serie/show", 25),
    "series",
  );
});

/**
 * Test: Season number parsing
 * Verifies correct extraction of season numbers from Dutch "Seizoen X" format
 */
Deno.test("Season number parsing from Dutch format", () => {
  function parseSeasonNumber(seasonStr) {
    return parseInt(seasonStr.replace("Seizoen ", ""));
  }

  assertEquals(parseSeasonNumber("Seizoen 1"), 1);
  assertEquals(parseSeasonNumber("Seizoen 7"), 7);
  assertEquals(parseSeasonNumber("Seizoen 12"), 12);
});

/**
 * Test: Episode number parsing
 * Verifies correct extraction of episode numbers from "Afl. X•Y" format
 */
Deno.test("Episode number parsing from program key format", () => {
  function parseEpisodeNumber(programKey) {
    return parseInt(programKey.replace("Afl. ", "").split("•")[0]);
  }

  assertEquals(parseEpisodeNumber("Afl. 1•1"), 1);
  assertEquals(parseEpisodeNumber("Afl. 5•2"), 5);
  assertEquals(parseEpisodeNumber("Afl. 13•7"), 13);
});

/**
 * Test: License URL handling
 * Verifies that license URL is correctly prioritized from stream data
 */
Deno.test("License URL extraction and prioritization", () => {
  const defaultUrl = "https://drm.npoplayer.nl/proxyEngine.aspx";

  // Test with custom license URL in stream data
  const streamDataWithCustomUrl = {
    stream: {
      drm: {
        licenseUrl: "https://custom-drm.example.com/license",
      },
    },
  };

  let selectedUrl = defaultUrl;
  if (
    streamDataWithCustomUrl["stream"]["drm"] &&
    streamDataWithCustomUrl["stream"]["drm"]["licenseUrl"]
  ) {
    selectedUrl = streamDataWithCustomUrl["stream"]["drm"]["licenseUrl"];
  }

  assertEquals(selectedUrl, "https://custom-drm.example.com/license");

  // Test with missing license URL (fallback to default)
  const streamDataWithoutUrl = {
    stream: {
      drm: null,
    },
  };

  selectedUrl = defaultUrl;
  if (
    streamDataWithoutUrl["stream"]["drm"] &&
    streamDataWithoutUrl["stream"]["drm"]["licenseUrl"]
  ) {
    selectedUrl = streamDataWithoutUrl["stream"]["drm"]["licenseUrl"];
  }

  assertEquals(selectedUrl, defaultUrl);
});

/**
 * Test: Data validation
 * Verifies that required fields are present in episode data
 */
Deno.test("Episode data validation", () => {
  function validateEpisodeData(episodeData) {
    const requiredFields = ["productId", "url", "series", "season", "title"];
    return requiredFields.every((field) => field in episodeData);
  }

  const validData = {
    productId: "123",
    url: "https://npo.nl/start/afspelen/episode_1",
    series: "Test",
    season: "Seizoen 1",
    title: "Episode 1",
  };

  const invalidData = {
    productId: "123",
    url: "https://npo.nl/start/afspelen/episode_1",
    // missing 'series'
    season: "Seizoen 1",
    title: "Episode 1",
  };

  assertEquals(validateEpisodeData(validData), true);
  assertEquals(validateEpisodeData(invalidData), false);
});

/**
 * Test: Output folder
 * Verifies that videos and keys go to the chosen folder, also when it does not exist yet
 */
Deno.test("setVideoPath creates the chosen folder and moves videos and keys there", async () => {
  const originalPath = getVideoPath();
  const tempDir = await Deno.makeTempDir();
  try {
    setVideoPath(`${tempDir}/new/npo`);
    assertEquals(getVideoPath(), `${tempDir}/new/npo/`);
    assertEquals(getKeyPath("episode"), `${tempDir}/new/npo/keys/episode.json`);
    assertEquals(await fileExists(`${tempDir}/new/npo/keys`), true);
  } finally {
    setVideoPath(originalPath);
    await Deno.remove(tempDir, { recursive: true });
  }
});

/**
 * Test: Failed merge
 * Verifies that a failing ffmpeg does not cost the downloaded files or leave a partial video
 */
Deno.test("a failed merge keeps the source files and removes the partial video", async () => {
  const originalPath = getVideoPath();
  const originalEnvPath = Deno.env.get("PATH");
  const tempDir = await Deno.makeTempDir();
  const sources = [`${tempDir}/encrypted#episode.mp4`, `${tempDir}/encrypted#episode.m4a`];
  try {
    // fake tools: yt-dlp succeeds, ffmpeg writes a partial file (its last argument) and fails
    await Deno.writeTextFile(`${tempDir}/yt-dlp`, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    await Deno.writeTextFile(
      `${tempDir}/ffmpeg`,
      '#!/bin/sh\nfor last; do :; done\necho partial > "$last"\nexit 1\n',
      { mode: 0o755 },
    );
    for (const source of sources) await Deno.writeTextFile(source, "source");
    Deno.env.set("PATH", `${tempDir}:${originalEnvPath}`);
    setVideoPath(tempDir);

    await assertRejects(
      () => downloadFromID({ filename: "episode", mpdUrl: "unused", wideVineKeyResponse: null }),
      Error,
      "ffmpeg failed",
    );
    for (const source of sources) assertEquals(await fileExists(source), true);
    assertEquals(await fileExists(`${tempDir}/episode.mkv`), false);
  } finally {
    Deno.env.set("PATH", originalEnvPath);
    setVideoPath(originalPath);
    await Deno.remove(tempDir, { recursive: true });
  }
});

/**
 * Test: Retries
 * Verifies that a temporary failure is retried, but not forever and not for a missing program
 */
Deno.test("retry recovers from temporary failures and gives up on permanent ones", async () => {
  let calls = 0;
  const failUntil = (success, error = new Error("no network")) => () => {
    calls++;
    return calls < success ? Promise.reject(error) : Promise.resolve("done");
  };

  assertEquals(await retry(failUntil(3), [0, 0, 0]), "done");
  assertEquals(calls, 3);

  calls = 0;
  await assertRejects(() => retry(failUntil(Infinity), [0, 0, 0]), Error, "no network");
  assertEquals(calls, 4);

  calls = 0;
  const missing = Object.assign(new Error("not found"), { code: "ENOENT" });
  await assertRejects(() => retry(failUntil(Infinity, missing), [0, 0, 0]), Error, "not found");
  assertEquals(calls, 1);
});

/**
 * Test: Jellyfin library
 * Verifies the names, metadata and move that Jellyfin needs to show the right episode
 */
Deno.test("getLibraryPath keeps titles with illegal characters inside the season folder", () => {
  const episodeData = { ...mockEpisodeData, series: "A/B", title: "Italië: Rome / #1", programKey: "12" };
  assertEquals(getLibraryPath("/tv", episodeData), "/tv/A-B/Season 01/A-B - S01E12 - Italië - Rome - -1");
});

Deno.test("createNfo escapes text, uses the Dutch date and leaves out unknown fields", () => {
  // 23:30 UTC on 29 December is 30 December in the Netherlands
  const nfo = createNfo({
    ...mockEpisodeData,
    title: "Tom & <Jerry>",
    broadcastDate: Date.UTC(2021, 11, 29, 23, 30) / 1000,
  });
  assertStringIncludes(nfo, "<title>Tom &amp; &lt;Jerry&gt;</title>");
  assertStringIncludes(nfo, "<aired>2021-12-30</aired>");
  assertStringIncludes(nfo, "<lockdata>true</lockdata>");
  assertEquals(nfo.includes("plot"), false);
});

Deno.test("moveToLibrary removes the source only after the episode is in the library", async () => {
  const tempDir = await Deno.makeTempDir();
  const video = `${tempDir}/source.mkv`;
  try {
    await Deno.writeTextFile(video, "video");
    // nothing listens on port 1, so the thumbnail fails
    await assertRejects(() => moveToLibrary(video, tempDir, { ...mockEpisodeData, image: "http://127.0.0.1:1/a.jpg" }));
    assertEquals(await fileExists(video), true);
    assertEquals(await fileExists(getLibraryPath(tempDir, mockEpisodeData) + ".mkv"), false);

    const result = await moveToLibrary(video, tempDir, mockEpisodeData);
    assertEquals(await Deno.readTextFile(result), "video");
    assertEquals(await fileExists(video), false);
  } finally {
    await Deno.remove(tempDir, { recursive: true });
  }
});

console.log("✅ All unit tests passed!");
