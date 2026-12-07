import { installedScriptc, setUpScriptc } from "../build/scriptc.ts";

/** tscore setup: puts the pinned, patched scriptc into ~/.tscore, downloaded where it's prebuilt, else built. Builds do
 * the download themselves when it's missing or older than tscore's patches. */
export async function setup() {
  await setUpScriptc();
  console.log(`scriptc is in ${installedScriptc}`);
}
