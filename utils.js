import { join, resolve } from "node:path";
import { mkdirSync, promises } from "node:fs";
import { unlink } from "node:fs/promises";
import { spawn } from "node:child_process";

//unlink
function parseBoolean(str) {
  if (str === "true") return true;
  if (str === "false") return false;
  if (str === undefined) return str;
  // Handle cases where the string is neither 'true' nor 'false'
  throw new Error("Invalid boolean string");
}

let videoPath = resolve("./videos") + "/";

function getVideoPath() {
  return videoPath;
}

function setVideoPath(path) {
  videoPath = join(resolve(path), "/");
  mkdirSync(join(videoPath, "keys"), { recursive: true });
}

const fileExists = async (path) => !!(await promises.stat(path).catch(() => false));

async function deleteFile(path) {
  // check if file exists
  if (await fileExists(path)) {
    try {
      await unlink(path.toString());
      console.log(`successfully deleted ${path}`);
    } catch (error) {
      console.error("there was an error:", error.message);
    }
  } else {
    console.warn(`file ${path} does not exist`);
  }
}

async function runCommand(command, args, result) {
  return await new Promise((success, reject) => {
    // inherit the terminal, so the tools can update their progress on one line
    const cmd = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"] });
    cmd.on("error", reject);
    cmd.on("close", (code) => {
      if (code === 0) success(result);
      else reject(new Error(`${command} failed (exit code ${code})`));
    });
  });
}

const sleep = (milliseconds) => {
  return new Promise((success) => setTimeout(success, milliseconds));
};

// runs action again after each pause (in milliseconds) while it keeps failing
async function retry(action, pauses) {
  for (const pause of pauses) {
    try {
      return await action();
    } catch (error) {
      // the program is not installed, so trying again cannot help
      if (error.code === "ENOENT") throw error;
      console.warn(`${error.message}, trying again in ${pause / 1000} seconds`);
      await sleep(pause);
    }
  }
  return await action();
}

function getEpisodeNumbers({ season, programKey }) {
  // remove the words "Seizoen" and "Afl."
  const seasonNumber = parseInt(season.replace("Seizoen ", ""));
  const episodeNumber = parseInt(programKey.replace("Afl. ", "").split("•")[0]);
  return {
    season: seasonNumber.toString().padStart(2, "0"),
    episode: episodeNumber.toString().padStart(2, "0"),
  };
}

function getKeyPath(filename) {
  return join(getVideoPath(), "/keys/", filename + ".json");
}

export {
  deleteFile,
  fileExists,
  getEpisodeNumbers,
  getKeyPath,
  getVideoPath,
  parseBoolean,
  retry,
  runCommand,
  setVideoPath,
  sleep,
};
