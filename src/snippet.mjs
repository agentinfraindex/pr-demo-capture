function plain(text) {
  return text.replace(/\s+/g, ' ').replace(/[\\|*_~<>#!&@\[\]`]/g, c => '&#' + c.charCodeAt(0) + ';')
}

export function snippet(report, redaction) {
  return [
    '## UI demo',
    '',
    plain(report.name) + ' · ' + report.shortSha,
    '',
    '![demo](demo.gif)',
    '',
    'Attach demo.gif/demo.mp4 by dragging into the PR comment, or use the `gh`/upload step of your choice.',
    '',
    '| Scenario | Kind | Result | Duration |',
    '| --- | --- | --- | ---: |',
    ...report.scenarios.map(s => '| ' + [plain(s.id), s.kind, s.result, s.duration.toFixed(2) + ' s'].join(' | ') + ' |'),
    '',
    redaction.blurred + ' values blurred; ' + redaction.leaks + ' leaks.',
    '',
    'Commit: ' + report.sha,
    ''
  ].join('\n')
}
