import { defineMessages } from "../../message";

export const messages = defineMessages("startup", {
  "startup.failedTitle": "GoAhead couldn’t start",
  "startup.failedBody":
    "{message}\n\nYour local data was not reset or overwritten. See the troubleshooting guide for recovery steps.",
  "startup.damagedDataBody":
    "The GoAhead data on this computer is damaged, and GoAhead cannot open it. Your local data was not reset or overwritten.\n\nDo not delete the GoAhead data folder. Make a copy of it before you try again. If GoAhead does not open after several tries, it shows a recovery window. There you can export the diagnostics and send the file with your report.",
  "startup.archiveChangedTitle": "GoAhead files were changed",
  "startup.archiveChangedBody":
    "Another program changed the GoAhead file app.asar. GoAhead runs now, but it will not open after you quit it.\n\nTo repair GoAhead, install it again. Your local data stays.",
  "startup.archiveChangedDownload": "Download GoAhead",
  "startup.filesDamagedBody":
    "Some GoAhead files are damaged or missing.\n\nTo repair GoAhead, install it again. Your local data stays.",
  "startup.newerDataUpdatingTitle": "Updating GoAhead",
  "startup.newerDataUpdatingBody":
    "A newer version of GoAhead saved your data. GoAhead installs the latest version and then opens again.\n\nYour local data was not reset or overwritten.",
  "startup.newerDataTitle": "Install the latest GoAhead",
  "startup.newerDataBody":
    "A newer version of GoAhead saved your data, and this version ({version}) cannot open it. Install the latest version to open your data.\n\nYour local data was not reset or overwritten.",
  "startup.newerDataDownload": "Download GoAhead",
  "startup.newerDataGuide": "Open guide",
  "startup.newerDataQuit": "Quit",
  "startup.newerDataLoopTitle": "The latest GoAhead did not open",
  "startup.newerDataLoopBody":
    "A newer version of GoAhead saved your data, and this version ({version}) cannot open it. GoAhead {loopVersion} stopped before it opened several times in a row, so it is not installed again.\n\nInstall a version newer than {loopVersion} when one is available. To get help, open the guide.\n\nYour local data was not reset or overwritten.",
  "startup.newerDataReleases": "Show releases",
  "startup.windowBlockedTitle": "GoAhead couldn’t open its window",
  "startup.windowBlockedBody":
    "Security software on this computer probably stopped the GoAhead window. Install the latest version of GoAhead, then start it again. If GoAhead still does not open, add GoAhead.exe as a trusted application in your security software. Smart App Control in Windows Security has no setting for this.\n\nYour local data was not reset or overwritten.",
  "startup.windowBlockedUpdatingBody":
    "Security software on this computer probably stopped the GoAhead window. GoAhead installs the latest version and then opens again.\n\nYour local data was not reset or overwritten.",
  "startup.recoveryWindowTitle": "GoAhead recovery",
  "startup.recoveryTitle": "GoAhead did not open",
  "startup.recoveryBody": {
    one: "GoAhead {version} stopped before it opened, {count} time in a row. Your local data was not reset or overwritten.",
    other:
      "GoAhead {version} stopped before it opened, {count} times in a row. Your local data was not reset or overwritten.",
  },
  "startup.recoveryHint":
    "Try again, or install the last version that opened. To get help, export the diagnostics and send the file with your report.",
  "startup.recoveryHintLatest":
    "GoAhead found no earlier version that can open your data. Try again, or install the latest version. To get help, export the diagnostics and send the file with your report.",
  "startup.recoveryHintDamagedData":
    "The GoAhead data on this computer is damaged. Another version of GoAhead cannot open it. Do not delete the data folder: open it and make a copy. Then export the diagnostics and send the file with your report.",
  "startup.lowDiskTitle": "GoAhead needs more disk space",
  "startup.lowDiskBody":
    "GoAhead {version} must upgrade your data before it opens, but the disk has too little free space. Free at least {size} on the disk that holds the GoAhead data folder, then try again.",
  "startup.lowDiskUnchanged": "GoAhead did not start the upgrade. Your local data is unchanged.",
  "startup.lowDiskUpgradeStopped":
    "The disk became full during the upgrade. GoAhead undid the step that did not finish. Your local data was not reset or lost.",
  "startup.recoveryRetry": "Try again",
  "startup.recoveryPreviousVersion": "Download previous version",
  "startup.recoveryLatestVersion": "Download latest version",
  "startup.recoveryExportDiagnostics": "Export diagnostics",
  "startup.recoveryOpenDataFolder": "Open data folder",
  "startup.recoveryQuit": "Quit",
  "startup.recoveryDiagnosticsSaved": "The diagnostics file is saved.",
  "startup.recoveryActionFailed": "GoAhead could not do this action.",
  "startup.databaseCheckTitle": "Checking the database",
  "startup.databaseCheckBody":
    "GoAhead checks your data before it opens. With a large database, this can take a few minutes.",
});
