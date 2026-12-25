import { deleteFile, fileExists, getVideoPath, retry, runCommand, sleep } from "./utils.js";

import os from "node:os";

async function downloadFromID(information) {
  if (information === null) {
    return null;
  }

  let filename = information.filename.toString();

  console.log(filename);

  const combinedFileName = getVideoPath() + filename + ".mkv";
  if (await fileExists(combinedFileName)) {
    console.log("File already downloaded");
    return combinedFileName;
  }

  filename = await downloadMpd(information.mpdUrl.toString(), filename);

  let key = null;

  if (information.wideVineKeyResponse !== null) {
    key = information.wideVineKeyResponse.toString();
  }

  return await decryptFiles(filename, key, information.subtitles ?? []);
}

async function downloadMpd(mpdUrl, filename) {
  const filenameFormat = "encrypted#" + filename + ".%(ext)s";
  const coreCount = os.cpus().length;
  const args = [
    "--allow-u",
    "--concurrent-fragments",
    coreCount,
    "--downloader",
    "aria2c",
    "-f",
    "bv,ba",
    "-P",
    getVideoPath(),
    "-o",
    filenameFormat,
    mpdUrl,
  ];
  return await retry(() => runCommand("yt-dlp", args, filename), [10_000, 30_000, 60_000]);
}

async function decryptFiles(filename, key, subtitles) {
  //console.log(getVideoPath());
  const encryptedFilename = "encrypted#" + filename;

  const mp4File = getVideoPath() + encryptedFilename + ".mp4";
  const m4aFile = getVideoPath() + encryptedFilename + ".m4a";

  if (key != null) {
    key = key.split(":")[1];
  }
  const resultFileName = await combineVideoAndAudio(
    filename,
    mp4File,
    m4aFile,
    key,
    subtitles,
  );

  await sleep(100);

  if (await fileExists(resultFileName)) {
    await deleteFile(mp4File);
    await deleteFile(m4aFile);
  }

  return resultFileName;
}

async function combineVideoAndAudio(filename, video, audio, key, subtitles) {
  const combinedFileName = getVideoPath() + filename + ".mkv";
  const decrypt = key != null ? ["-decryption_key", key] : [];
  // subtitles are unencrypted WebVTT files that ffmpeg reads straight from their URL
  // without -xerror ffmpeg can exit with 0 after a read error, leaving an empty video
  const args = [
    "-xerror",
    "-hide_banner",
    "-loglevel",
    "warning",
    "-stats",
    ...decrypt,
    "-i",
    video,
    ...decrypt,
    "-i",
    audio,
  ];
  subtitles.forEach(({ location }) => args.push("-i", location));
  args.push("-map", "0:v", "-map", "1:a");
  subtitles.forEach(({ iso, name }, i) => {
    args.push("-map", `${i + 2}`, `-metadata:s:s:${i}`, `language=${iso}`, `-metadata:s:s:${i}`, `title=${name}`);
  });
  args.push("-c", "copy", combinedFileName);
  try {
    return await runCommand("ffmpeg", args, combinedFileName);
  } catch (error) {
    // a partial file would be seen as "already downloaded" on the next run
    if (await fileExists(combinedFileName)) await deleteFile(combinedFileName);
    throw error;
  }
}

export { downloadFromID };
