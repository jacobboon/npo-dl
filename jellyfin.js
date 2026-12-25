import { basename, join } from "node:path";
import { copyFile, mkdir, rename, writeFile } from "node:fs/promises";
import axios from "axios";
import { XMLBuilder } from "fast-xml-parser";
import { deleteFile, getEpisodeNumbers } from "./utils.js";

const cleanName = (name) => name.replaceAll(": ", " - ").replace(/[/\\?%*:|"<>#]/g, "-");

// path of an episode in a Jellyfin library, without extension
function getLibraryPath(libraryDir, episodeData) {
  const { season, episode } = getEpisodeNumbers(episodeData);
  const series = cleanName(episodeData.series);
  const name = `${series} - S${season}E${episode} - ${cleanName(episodeData.title)}`;
  return join(libraryDir, series, `Season ${season}`, name);
}

function createNfo(episodeData) {
  const { season, episode } = getEpisodeNumbers(episodeData);
  const { title, series, plot, broadcastDate, broadcaster } = episodeData;
  const details = {
    title,
    showtitle: series,
    season: parseInt(season),
    episode: parseInt(episode),
    plot,
    // sv-SE formats dates as yyyy-mm-dd
    aired: broadcastDate &&
      new Date(broadcastDate * 1000).toLocaleDateString("sv-SE", { timeZone: "Europe/Amsterdam" }),
    studio: broadcaster,
    // NPO numbers its seasons differently than TMDB and TVDB, so their data would be of another episode
    lockdata: true,
  };
  const known = Object.fromEntries(Object.entries(details).filter(([, value]) => value != null));
  return '<?xml version="1.0" encoding="utf-8"?>\n' + new XMLBuilder({ format: true }).build({ episodedetails: known });
}

async function moveToLibrary(video, libraryDir, episodeData) {
  const path = getLibraryPath(libraryDir, episodeData);
  await mkdir(join(path, ".."), { recursive: true });

  // the video goes last: its presence means that the episode is complete
  await writeFile(path + ".nfo", createNfo(episodeData));
  if (episodeData.image) {
    const image = await axios.get(episodeData.image, { responseType: "arraybuffer" });
    await writeFile(path + "-thumb.jpg", new Uint8Array(image.data));
  }
  // the library can be on another disk, where rename does not work, and Jellyfin must not see a partial video
  await copyFile(video, path + ".mkv.part");
  await rename(path + ".mkv.part", path + ".mkv");
  await deleteFile(video);

  console.log(`added ${basename(path)} to the Jellyfin library`);
  return path + ".mkv";
}

export { createNfo, getLibraryPath, moveToLibrary };
