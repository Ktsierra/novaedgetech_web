import { CSSProperties } from 'react';
import { WorkItem } from './journeyText';

const v = (vars: Record<string, string>) => vars as CSSProperties;
const pad = (n: number) => String(n).padStart(2, '0');

const CardBody = ({ w, index, total }: { w: WorkItem; index: number; total: number }) => (
  <>
    <div className="j-wcard-top">
      <span>{pad(index + 1)} / {pad(total)}</span>
      <span className="j-wcard-status">{w.status}</span>
    </div>
    <div className="j-wcard-shot">
      <img src={w.image} alt={w.alt} loading="lazy" />
    </div>
    <div className="j-wcard-body">
      <h3 className="j-wcard-title">{w.title}</h3>
      <p className="j-wcard-blurb">{w.blurb}</p>
      <div className="j-wcard-tags">{w.tags.map(t => <span key={t}>{t}</span>)}</div>
    </div>
    <div className="j-wcard-cta">{w.cta} {w.href && <span>↗</span>}</div>
    <div className="j-scanlines" />
    <div className="j-sheen" />
  </>
);

const WorkCard = ({ w, index, total }: { w: WorkItem; index: number; total: number }) => (
  <article data-at={w.at} className="j-rise j-work-item" style={v({ '--rise': '46px', '--offset': `${String(w.offset)}px`, '--acc': w.accent })}>
    {w.href
      ? <a className="j-wcard j-wcard--link" href={w.href} target="_blank" rel="noopener noreferrer" data-hov style={v({ '--tilt': w.tilt })}><CardBody w={w} index={index} total={total} /></a>
      : <div className="j-wcard" style={v({ '--tilt': w.tilt })}><CardBody w={w} index={index} total={total} /></div>}
    <div className="j-beam" />
    <div className="j-beam-glow" />
  </article>
);

export default WorkCard;
