import React from 'react';
import plan from '../../plans/ramir-60-100.md?raw';
import videos from '../../docs/sprint-videos-2026-11.md?raw';
import sources from '../../docs/sprint-evidence-2026-11.md?raw';

const texts = { plan, videos, sources };

export default function GuideContent({ page, Markdown }) {
  return <Markdown source={texts[page]} page={page} />;
}
