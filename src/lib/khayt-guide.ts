// The guide on khaytapp.com for a file made with Claude 3D Builds, in the reader's language. The site has the same
// nine languages; its folders are lower case ("pt-br") and English has none.
export const claudeBuildsGuideUrl = (locale: string) =>
  `https://khaytapp.com/${locale === "en" ? "" : `${locale.toLowerCase()}/`}help/claude-3d-builds/`;
