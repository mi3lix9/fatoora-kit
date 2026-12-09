module.exports = {
  projectRoot: __dirname,
  watchFolders: [__dirname],
  resolver: {
    useWatchman: false,
    unstable_enablePackageExports: true,
    unstable_conditionNames: ["react-native", "import", "require", "default"]
  }
}
