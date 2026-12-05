export function ensureIosLocalNetworking(plist: string, enabled: boolean): string {
  if (!enabled) return plist;
  if (/<key>NSAllowsLocalNetworking<\/key>\s*<true\s*\/>/.test(plist)) return plist;

  const transportKey = /<key>NSAppTransportSecurity<\/key>\s*<dict>/;
  if (transportKey.test(plist)) {
    return plist.replace(transportKey, match =>
      match + '\n        <key>NSAllowsLocalNetworking</key>\n        <true/>');
  }

  const rootClose = plist.lastIndexOf('</dict>');
  if (rootClose < 0) throw new Error('ios_info_plist_root_dictionary_missing');
  const transport = '\n    <key>NSAppTransportSecurity</key>\n' +
    '    <dict>\n' +
    '        <key>NSAllowsLocalNetworking</key>\n' +
    '        <true/>\n' +
    '    </dict>\n';
  return plist.slice(0, rootClose) + transport + plist.slice(rootClose);
}
