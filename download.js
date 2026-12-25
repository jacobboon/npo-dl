import { deleteFile, fileExists, getVideoPath, runCommand, sleep } from "./utils.js";

const videoPath = getVideoPath();
import os from "node:os";

async function downloadFromID(information) {
  if (information === null) {
    return null;
  }

  let filename = information.filename.toString();

  console.log(filename);

  const combinedFileName = videoPath + filename + ".mkv";
  if (await fileExists(combinedFileName)) {
    console.log("File already downloaded");
    return combinedFileName;
  }

  console.log(information);

  filename = await downloadMpd(information.mpdUrl.toString(), filename);

  console.log(filename);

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
    videoPath,
    "-o",
    filenameFormat,
    mpdUrl,
  ];
  return await runCommand("yt-dlp", args, filename);
}

async function decryptFiles(filename, key, subtitles) {
  //console.log(videoPath);
  const encryptedFilename = "encrypted#" + filename;

  const mp4File = videoPath + encryptedFilename + ".mp4";
  const m4aFile = videoPath + encryptedFilename + ".m4a";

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
  const combinedFileName = videoPath + filename + ".mkv";
  const decrypt = key != null ? ["-decryption_key", key] : [];
  // subtitles are unencrypted WebVTT files that ffmpeg reads straight from their URL
  const args = [...decrypt, "-i", video, ...decrypt, "-i", audio];
  subtitles.forEach(({ location }) => args.push("-i", location));
  args.push("-map", "0:v", "-map", "1:a");
  subtitles.forEach(({ iso, name }, i) => {
    args.push("-map", `${i + 2}`, `-metadata:s:s:${i}`, `language=${iso}`, `-metadata:s:s:${i}`, `title=${name}`);
  });
  args.push("-c", "copy", combinedFileName);
  return await runCommand("ffmpeg", args, combinedFileName);
}

export { downloadFromID };
