import { XMLParser } from "fast-xml-parser";
import getWvKeys from "./getwvkeys.js";
import { existsSync, mkdirSync, readFileSync, writeFile } from "node:fs";
import process from "node:process";
import { fileExists, getKeyPath, getVideoPath } from "./utils.js";
import axios from "axios";

const options = {
  ignoreAttributes: false,
  removeNSPrefix: true,
};
const parser = new XMLParser(options);

const WidevineProxyUrl = "https://drm.npoplayer.nl/proxyEngine.aspx";

//set as environment variable or replace with your own key
const authKey = process.env.GETWVKEYS_API_KEY || "";
// check that all required environment variables are set one by one
if (!authKey) {
  console.error(
    "GETWVKEYS_API_KEY is not set, enter key from https://getwvkeys.cc/me",
  );
  process.exit(1);
}

const videoPath = getVideoPath();

if (!existsSync(videoPath)) {
  mkdirSync(videoPath);
  mkdirSync(videoPath + "/keys");
}

const api = "https://npo.nl/start/api/domain";

const urlTypes = Object.freeze({
  EPISODE: "episode",
  SEASON: "season",
  SERIES: "series",

  UNKNOWN: "unknown",
});

async function getSeriesData(seriesSlug) {
  const seasons = (await axios.get(`${api}/series-seasons?slug=${seriesSlug}`)).data;
  const seasonsData = await Promise.all(seasons.map((season) => getSeasonData(season.guid)));
  return seasonsData.flat();
}

async function getSeasonGuid(seriesSlug, seasonSlug) {
  const seasons = (await axios.get(`${api}/series-seasons?slug=${seriesSlug}`)).data;
  const season = seasons.find((season) => season.slug === seasonSlug);
  if (!season) {
    throw new Error(`Season "${seasonSlug}" not found in series "${seriesSlug}"`);
  }
  return season.guid;
}

async function getSeasonData(seasonGuid) {
  const episodes = (await axios.get(`${api}/programs-by-season?guid=${seasonGuid}`)).data;
  return episodes.map(toEpisodeData);
}

function getUrlType(url) {
  // /start/afspelen/<episode> or /start/serie/<series>[/<season>[/<episode>]], optionally ending in /afspelen
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  if (parts.at(-1) === "afspelen" && parts.length > 2) parts.pop();
  if (parts[1] === "afspelen" && parts.length === 3) {
    return { urlType: urlTypes.EPISODE, episodeSlug: parts[2] };
  }
  if (parts[1] === "serie") {
    const [, , seriesSlug, seasonSlug, episodeSlug] = parts;
    if (episodeSlug) return { urlType: urlTypes.EPISODE, episodeSlug };
    if (seasonSlug) return { urlType: urlTypes.SEASON, seriesSlug, seasonSlug };
    if (seriesSlug) return { urlType: urlTypes.SERIES, seriesSlug };
  }
  return { urlType: urlTypes.UNKNOWN };
}

async function getEpisodesData(url) {
  const { urlType, seriesSlug, seasonSlug, episodeSlug } = getUrlType(url);

  console.log(`urlType: ${urlType}`);

  if (urlType === urlTypes.SERIES) {
    console.log("getting series data");
    return await getSeriesData(seriesSlug);
  } else if (urlType === urlTypes.SEASON) {
    console.log("getting season data");
    return await getSeasonData(await getSeasonGuid(seriesSlug, seasonSlug));
  } else if (urlType === urlTypes.EPISODE) {
    console.log("getting episode data");
    return [await getEpisodeData(episodeSlug)];
  } else {
    throw new Error("Unknown url type");
  }
}

async function getEpisodeData(episodeSlug) {
  return toEpisodeData((await axios.get(`${api}/program-detail?slug=${episodeSlug}`)).data);
}

function toEpisodeData(episodeData) {
  return {
    productId: episodeData.productId,
    url: `https://npo.nl/start/afspelen/${episodeData.slug}/afspelen`,
    series: episodeData.series.title,
    season: episodeData.season.seasonKey,
    title: episodeData.title,
    programKey: episodeData.programKey,
  };
}

async function getCookie(config) {
  const result = await axios.request(
    "https://npo.nl/start/api/auth/session",
    config,
  );

  const responseCookies = [];
  result.headers["set-cookie"].forEach((cookie) => {
    responseCookies.push(cookie.substring(0, cookie.indexOf(";")));
  });

  return responseCookies[0] + ";" + responseCookies[1];
}

async function getJwtToken(productId, config) {
  const playerToken = await axios.request(
    `https://npo.nl/start/api/domain/player-token?productId=${productId}`,
    config,
  );
  return playerToken.data.jwt;
}

async function getStreamData(url, config) {
  console.log(`Getting stream data for ${url}`);
  const streamData = await axios.post(
    "https://prod.npoplayer.nl/stream-link",
    {
      "profileName": "dash",
      "drmType": "widevine",
      "referrerUrl": url,
    },
    config,
  ).catch(() => {
    console.log("Most likely a premium episode, skipping...");
  });

  if (!streamData || streamData.status !== 200) {
    return null;
  }

  return streamData.data;
}

async function getMpdData(mpdUrl, config) {
  const mpdData = await axios.request(mpdUrl, config);
  return parser.parse(mpdData.data);
}

async function getInformation(episodeData) {
  const config = {
    headers: {
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0",
      "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.5",
      "Accept-Encoding": "gzip, deflate, br",
      "Connection": "keep-alive",
    },
  };

  const filename = generateFileName(episodeData);
  console.log(`${filename} - ${episodeData.url}`);
  const keyPath = getKeyPath(filename);

  const keyExists = await fileExists(keyPath);
  if (keyExists) {
    console.log(`key exists for ${keyPath}`);
    // read key from file
    const key = readFileSync(keyPath, "utf8");
    return JSON.parse(key);
  }

  config["headers"]["Cookie"] = await getCookie(config);
  config["headers"]["Authorization"] = await getJwtToken(episodeData.productId, config);

  const streamData = await getStreamData(episodeData.url, config);

  if (streamData === null) {
    console.log("no stream data found");
    return null;
  }

  const mpdUrl = streamData["stream"]["streamURL"];
  const mpdData = await getMpdData(mpdUrl, config);

  let pssh = "";
  // check if the mpdData contains the necessary information
  if ("ContentProtection" in mpdData["MPD"]["Period"]["AdaptationSet"][1]) {
    const contentProtections = mpdData["MPD"]["Period"]["AdaptationSet"][1]["ContentProtection"];
    // filter out where @_value==widevine
    const widevineContent = contentProtections.filter((contentProtection) =>
      contentProtection["@_value"] === "Widevine"
    )[0];
    pssh = widevineContent.pssh || "";
  }

  let widevineProxyUrl = WidevineProxyUrl;
  if (streamData["stream"]["drm"] && streamData["stream"]["drm"]["licenseUrl"]) {
    widevineProxyUrl = streamData["stream"]["drm"]["licenseUrl"];
  }

  const information = {
    "filename": filename,
    "pssh": pssh,
    "mpdUrl": streamData["stream"]["streamURL"],
    "subtitles": (streamData["assets"]?.["subtitles"] ?? []).map(({ iso, name, location }) => ({
      iso,
      name,
      location,
    })),
    "wideVineKeyResponse": null,
  };

  if (pssh.length !== 0) {
    const WVKey = (await getWVKeys(pssh, widevineProxyUrl)).toString();
    information.wideVineKeyResponse = WVKey.trim();
  } else {
    console.log("probably no drm");
  }

  writeKeyFile(keyPath, JSON.stringify(information));

  return information;
}

function writeKeyFile(path, data) {
  writeFile(path, data, "utf8", (err) => {
    if (err) {
      console.log(`Error writing file: ${err}`);
    } else {
      console.log(`${path} is written successfully!`);
    }
  });
}

async function getWVKeys(pssh, customLicenseUrl) {
  const promise = new Promise((success, reject) => {
    if (authKey === "") {
      reject("no auth key");
    }
    const licenseUrl = customLicenseUrl || WidevineProxyUrl;

    const js_getWVKeys = new getWvKeys(
      pssh,
      licenseUrl,
      authKey,
      "",
      "https://getwvkeys.cc/pywidevine",
      "",
      false,
    );
    js_getWVKeys.getWvKeys().then((result) => {
      success(result);
    }).catch((error) => {
      console.error("Error getting Widevine keys:", error);
      reject(error);
    });
  });
  return await promise;
}

function generateFileName(episodeData) {
  const rawSerie = episodeData.series;
  const rawTitle = episodeData.title;
  const rawNumber = episodeData.programKey;
  const rawSeason = episodeData.season;

  let filename = "";

  filename += rawSerie + " - ";
  // remove word "Seizoen" from rawSeason
  const seasonNumber = parseInt(rawSeason.replace("Seizoen ", ""));
  const episodeNumber = parseInt(
    rawNumber.replace("Afl. ", "").split("•")[0],
  );
  // add season and episode number to filename formatted as SxxExx
  filename += "S" + seasonNumber.toString().padStart(2, "0") + "E" +
    episodeNumber.toString().padStart(2, "0") + " - ";
  filename += rawTitle;

  // remove illegal characters from filename
  filename = filename.replace(/[/\\?%*:|"<>]/g, "#");

  return filename;
}

export { getCookie, getEpisodesData, getInformation };
