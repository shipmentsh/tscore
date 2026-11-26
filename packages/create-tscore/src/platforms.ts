import { copy, listed } from "./copy.ts";

export const PLATFORMS = copy.platforms;
export type Platform = keyof typeof PLATFORMS;
export const ALL = Object.keys(PLATFORMS) as Platform[];

const APPLE: Platform[] = ["iphone", "ipad", "mac"];
const isIOS = (platform: Platform) => platform === "iphone" || platform === "ipad";

/** The app folder a platform's app is in: one for all Apple devices. */
export const folderOf = (platform: Platform) => (APPLE.includes(platform) ? "apple" : platform);

export const labels = (platforms: Platform[]) =>
  listed(platforms.map((platform) => PLATFORMS[platform]));

/** The Xcode project with its one target set up for just these devices, native SwiftUI on each. */
export const withAppleDevices = (pbxproj: string, devices: Platform[]) => {
  const ios = devices.filter(isIOS);
  const platforms = [
    ios.length > 0 && "iphoneos iphonesimulator",
    devices.includes("mac") && "macosx",
  ]
    .filter(Boolean)
    .join(" ");
  const family = ios.map((device) => (device === "iphone" ? "1" : "2")).join(",");
  const set = pbxproj.replaceAll(
    /SUPPORTED_PLATFORMS = [^;]*;/g,
    `SUPPORTED_PLATFORMS = "${platforms}";`,
  );
  return family
    ? set.replaceAll(/TARGETED_DEVICE_FAMILY = [^;]*;/g, `TARGETED_DEVICE_FAMILY = "${family}";`)
    : set.replaceAll(/^[ \t]*TARGETED_DEVICE_FAMILY = [^;]*;\n/gm, "");
};

/** The `tscore dev` keys that start these platforms' apps. */
export const devKeys = (picks: Platform[]) =>
  [
    picks.some(isIOS) && copy.next.keys.ios,
    picks.includes("mac") && copy.next.keys.mac,
    picks.includes("android") && copy.next.keys.android,
  ].filter((key) => key !== false);
