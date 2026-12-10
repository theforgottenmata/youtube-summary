import type { PGlite } from '@electric-sql/pglite';
import { parseVector, vectorLiteral } from '../discover/discover-repository.ts';
import type { TimedItem } from '../domain/note.ts';

export interface WatchedVideo {
  video_id: string;
  title: string;
  channel_name: string | null;
  embedding: number[];
  watch_count: number;
  first_watched_at: Date;
  last_watched_at: Date;
}

export interface OverviewTopicInput {
  label: string;
  videoCount: number;
  watchCount: number;
  share: number;
  firstWatchedAt: Date | null;
  lastWatchedAt: Date | null;
  trend: Trend;
  monthly: Record<string, number>;
  channels: Array<{ name: string; count: number }>;
  centroid: number[];
  exampleVideoIds: string[];
  members: Array<{ videoId: string; similarity: number }>;
  subtopics?: SubtopicInput[];
  /** Druh převzatý z minulého přehledu (jinak ho určí model). */
  kind?: 'learn' | 'fun' | null;
}

export interface SubtopicInput {
  label: string;
  videoCount: number;
  watchCount: number;
  /** Podíl na zhlédnutích tématu. */
  share: number;
  centroid: number[];
  exampleVideoIds: string[];
  memberIds: string[];
}

export interface TopicVideoRow {
  video_id: string;
  youtube_id: string;
  title: string | null;
  channel_name: string | null;
  thumbnail_url: string | null;
  analyzed: boolean;
  subtopic_id: string | null;
  watch_count: number;
  last_watched_at: Date | null;
}

export interface SubtopicRow {
  id: string;
  topic_id: string;
  position: number;
  label: string;
  video_count: number;
  watch_count: number;
  share: number;
  example_video_ids: string[];
}

export type Trend = 'new' | 'rising' | 'steady' | 'fading' | 'dormant';

export interface OverviewProfileRow {
  id: string;
  model: string;
  videos_used: number;
  watches_used: number;
  labeled_by: string;
  first_watched_at: Date | null;
  last_watched_at: Date | null;
  created_at: Date;
}

export interface OverviewTopicRow {
  id: string;
  position: number;
  label: string;
  video_count: number;
  watch_count: number;
  share: number;
  first_watched_at: Date | null;
  last_watched_at: Date | null;
  trend: Trend;
  kind: 'learn' | 'fun' | null;
  /** Druh zvolil uživatel (ne model). */
  kind_manual: boolean;
  monthly: Record<string, number>;
  channels: Array<{ name: string; count: number }>;
  centroid: number[];
  example_video_ids: string[];
  analyzed_count: number;
  notes_count: number;
}

export interface TopicNote {
  run_id: string;
  video_id: string;
  youtube_id: string;
  title: string | null;
  channel_name: string | null;
  summary: string;
  takeaways: TimedItem[];
  actions: TimedItem[];
  facts: TimedItem[];
}

export interface TopicCandidate {
  video_id: string;
  youtube_id: string;
  title: string | null;
  channel_name: string | null;
  watch_count: number;
  last_watched_at: Date | null;
  similarity: number;
}

export interface CardItem {
  text: string;
  sources: number[];
}

export interface CardSource {
  n: number;
  videoId: string;
  youtubeId: string;
  title: string | null;
  channelName: string | null;
  startS: number | null;
  text: string;
}

export interface KnowledgeCardInput {
  label: string;
  centroid: number[];
  notesHash: string;
  notesUsed: number;
  overview: string;
  principles: CardItem[];
  actions: CardItem[];
  disagreements: CardItem[];
  gaps: string[];
  sources: CardSource[];
  model: string;
  usage?: unknown;
}

export interface KnowledgeCardRow {
  id: string;
  topic_id: string | null;
  label: string;
  notes_hash: string;
  notes_used: number;
  overview: string;
  principles: CardItem[];
  actions: CardItem[];
  disagreements: CardItem[];
  gaps: string[];
  sources: CardSource[];
  model: string;
  created_at: Date;
}

/** Karta se přenese na nové téma, když jsou si středy aspoň takto podobné. */
const CARD_CARRY_OVER_SIMILARITY = 0.85;

/** Dotazy pro dlouhodobý přehled. */
export class OverviewRepository {
  readonly #db: PGlite;

  constructor(db: PGlite) {
    this.#db = db;
  }

  /** Celá historie sledování (bez YouTube Music), jen videa s embeddingem názvu. */
  async listWatchedVideos(userId: string, model: string): Promise<WatchedVideo[]> {
    const { rows } = await this.#db.query<Omit<WatchedVideo, 'embedding'> & { embedding: string }>(
      `select v.id as video_id, v.title, v.channel_name, e.embedding::text as embedding,
              count(*)::int as watch_count, min(we.watched_at) as first_watched_at, max(we.watched_at) as last_watched_at
         from watch_events we
         join videos v on v.id = we.video_id
         join video_embeddings e on e.video_id = v.id and e.model = $2
        where we.user_id = $1 and coalesce(we.product, 'YouTube') <> 'YouTube Music'
        group by v.id, v.title, v.channel_name, e.embedding
        order by v.youtube_id`,
      [userId, model],
    );
    return rows.map((r) => ({ ...r, embedding: parseVector(r.embedding) }));
  }

  /** Počet zhlédnutí po měsících pro každé video (pro časovou osu témat). */
  async monthlyWatches(userId: string): Promise<Map<string, Record<string, number>>> {
    const { rows } = await this.#db.query<{ video_id: string; month: string; n: number }>(
      `select video_id, to_char(date_trunc('month', watched_at), 'YYYY-MM') as month, count(*)::int as n
         from watch_events
        where user_id = $1 and coalesce(product, 'YouTube') <> 'YouTube Music'
        group by 1, 2`,
      [userId],
    );
    const out = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const m = out.get(r.video_id) ?? {};
      m[r.month] = r.n;
      out.set(r.video_id, m);
    }
    return out;
  }

  /** Analyzovaná videa v knihovně, která nejsou v historii (vložená odkazem), s embeddingem názvu. */
  async listAnalyzedOutsideHistory(userId: string, model: string): Promise<Array<{ video_id: string; embedding: number[] }>> {
    const { rows } = await this.#db.query<{ video_id: string; embedding: string }>(
      `select v.id as video_id, e.embedding::text as embedding
         from library_items li
         join videos v on v.id = li.video_id
         join video_embeddings e on e.video_id = v.id and e.model = $2
        where li.user_id = $1 and v.current_analysis_run_id is not null
          and not exists (select 1 from watch_events we where we.video_id = v.id and we.user_id = $1)`,
      [userId, model],
    );
    return rows.map((r) => ({ video_id: r.video_id, embedding: parseVector(r.embedding) }));
  }

  async saveProfile(
    userId: string,
    meta: { model: string; videosUsed: number; watchesUsed: number; labeledBy: string; firstWatchedAt: Date | null; lastWatchedAt: Date | null },
    topics: OverviewTopicInput[],
  ): Promise<string> {
    return this.#db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into overview_profiles (user_id, model, videos_used, watches_used, labeled_by, first_watched_at, last_watched_at)
         values ($1, $2, $3, $4, $5, $6, $7) returning id`,
        [userId, meta.model, meta.videosUsed, meta.watchesUsed, meta.labeledBy, meta.firstWatchedAt, meta.lastWatchedAt],
      );
      const profileId = rows[0]!.id;
      const topicIds: string[] = [];
      for (const [position, t] of topics.entries()) {
        const res = await tx.query<{ id: string }>(
          `insert into overview_topics (profile_id, position, label, video_count, watch_count, share, first_watched_at,
             last_watched_at, trend, monthly, channels, centroid, example_video_ids, kind)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::vector, $13, $14) returning id`,
          [
            profileId,
            position,
            t.label,
            t.videoCount,
            t.watchCount,
            t.share,
            t.firstWatchedAt,
            t.lastWatchedAt,
            t.trend,
            JSON.stringify(t.monthly),
            JSON.stringify(t.channels),
            vectorLiteral(t.centroid),
            JSON.stringify(t.exampleVideoIds),
            t.kind ?? null,
          ],
        );
        const topicId = res.rows[0]!.id;
        topicIds.push(topicId);
        if (t.members.length > 0) {
          await tx.query(
            `insert into overview_topic_videos (topic_id, video_id, similarity)
             select $1, x.video_id, x.similarity from jsonb_to_recordset($2::jsonb) as x(video_id uuid, similarity real)
             on conflict do nothing`,
            [topicId, JSON.stringify(t.members.map((m) => ({ video_id: m.videoId, similarity: m.similarity })))],
          );
        }
        for (const [subPosition, sub] of (t.subtopics ?? []).entries()) {
          const subRes = await tx.query<{ id: string }>(
            `insert into overview_subtopics (topic_id, position, label, video_count, watch_count, share, centroid, example_video_ids)
             values ($1, $2, $3, $4, $5, $6, $7::vector, $8) returning id`,
            [topicId, subPosition, sub.label, sub.videoCount, sub.watchCount, sub.share, vectorLiteral(sub.centroid), JSON.stringify(sub.exampleVideoIds)],
          );
          await tx.query(`update overview_topic_videos set subtopic_id = $1 where topic_id = $2 and video_id = any($3::uuid[])`, [
            subRes.rows[0]!.id,
            topicId,
            sub.memberIds,
          ]);
        }
      }
      // Staré profily pryč; jejich karty ztratí téma (set null) a přenesou se na nejpodobnější nová.
      await tx.query(`delete from overview_profiles where user_id = $1 and id <> $2`, [userId, profileId]);
      // Karta přejde jen na téma, které obsahuje víc než polovinu videí, ze kterých vznikla
      // (podobnost středů velkých témat je skoro vždy vysoká, takže by karty skákaly k cizím tématům).
      for (const [i, t] of topics.entries()) {
        await tx.query(
          `update knowledge_cards set topic_id = $1, label = $4
            where id = (select c.id from knowledge_cards c,
                          lateral (select count(distinct s->>'videoId') as total,
                                          count(distinct s->>'videoId') filter (where s->>'videoId' = any($3::text[])) as hit
                                     from jsonb_array_elements(c.sources) s) x
                         where c.user_id = $2 and c.topic_id is null and x.total > 0 and x.hit * 2 > x.total
                         order by x.hit desc limit 1)`,
          [topicIds[i], userId, t.members.map((m) => m.videoId), t.label],
        );
      }
      await tx.query(`delete from knowledge_cards where user_id = $1 and topic_id is null`, [userId]);
      // Ruční volba učení/zábava: každá volba jen na své nejpodobnější téma a jen když je i ona
      // pro to téma nejpodobnější (párování 1:1), ať se jedna volba nerozleje na víc témat.
      const { rows: choices } = await tx.query<{ kind: 'learn' | 'fun'; centroid: string }>(
        `select kind, centroid::text as centroid from topic_kind_choices where user_id = $1`,
        [userId],
      );
      const choiceVectors = choices.map((c) => parseVector(c.centroid));
      const sim = (a: number[], b: number[]) => a.reduce((acc, x, d) => acc + x * b[d]!, 0);
      const bestTopic = choiceVectors.map((v) => {
        let best = -1;
        let bestSim = -Infinity;
        topics.forEach((t, i) => {
          const x = sim(v, t.centroid);
          if (x > bestSim) [best, bestSim] = [i, x];
        });
        return bestSim >= CARD_CARRY_OVER_SIMILARITY ? best : -1;
      });
      for (const [i, t] of topics.entries()) {
        let pick = -1;
        let pickSim = -Infinity;
        choiceVectors.forEach((v, c) => {
          if (bestTopic[c] !== i) return;
          const x = sim(v, t.centroid);
          if (x > pickSim) [pick, pickSim] = [c, x];
        });
        if (pick >= 0) await tx.query(`update overview_topics set kind = $2, kind_manual = true where id = $1`, [topicIds[i], choices[pick]!.kind]);
      }
      return profileId;
    });
  }

  /**
   * Analyzovaná videa, která v aktuálním profilu nemají téma (analyzovaná po přepočtu),
   * přiřadí k nejbližšímu tématu, pokud je dost podobné. Vrací počet přiřazených.
   */
  async assignAnalyzedVideos(userId: string, model: string, minSimilarity: number): Promise<number> {
    const res = await this.#db.query(
      `with profile as (select id from overview_profiles where user_id = $1 order by created_at desc limit 1)
       insert into overview_topic_videos (topic_id, video_id, similarity)
       select x.topic_id, v.id, x.sim
         from library_items li
         join videos v on v.id = li.video_id
         join video_embeddings e on e.video_id = v.id and e.model = $2
         cross join lateral (
           select t.id as topic_id, 1 - (t.centroid <=> e.embedding) as sim
             from overview_topics t where t.profile_id = (select id from profile)
            order by t.centroid <=> e.embedding limit 1
         ) x
        where li.user_id = $1 and v.current_analysis_run_id is not null and x.sim >= $3
          and not exists (
            select 1 from overview_topic_videos tv join overview_topics t2 on t2.id = tv.topic_id
             where tv.video_id = v.id and t2.profile_id = (select id from profile))
       on conflict do nothing`,
      [userId, model, minSimilarity],
    );
    return res.affectedRows ?? 0;
  }

  async latestProfile(userId: string): Promise<{ profile: OverviewProfileRow; topics: OverviewTopicRow[] } | null> {
    const { rows } = await this.#db.query<OverviewProfileRow>(
      `select id, model, videos_used, watches_used, labeled_by, first_watched_at, last_watched_at, created_at
         from overview_profiles where user_id = $1 order by created_at desc limit 1`,
      [userId],
    );
    const profile = rows[0];
    if (!profile) return null;
    const topics = await this.#db.query<Omit<OverviewTopicRow, 'centroid'> & { centroid: string }>(
      `select t.id, t.position, t.label, t.video_count, t.watch_count, t.share, t.first_watched_at, t.last_watched_at,
              t.trend, t.kind, t.kind_manual, t.monthly, t.channels, t.centroid::text as centroid, t.example_video_ids,
              count(v.current_analysis_run_id)::int as analyzed_count,
              count(n.analysis_run_id)::int as notes_count
         from overview_topics t
         left join overview_topic_videos tv on tv.topic_id = t.id
         left join videos v on v.id = tv.video_id
         left join video_notes n on n.analysis_run_id = v.current_analysis_run_id
        where t.profile_id = $1
        group by t.id
        order by t.position`,
      [profile.id],
    );
    return { profile, topics: topics.rows.map((t) => ({ ...t, centroid: parseVector(t.centroid) })) };
  }

  async setTopicKinds(items: Array<{ id: string; kind: 'learn' | 'fun' | null }>): Promise<void> {
    for (const i of items) await this.#db.query(`update overview_topics set kind = $2 where id = $1`, [i.id, i.kind]);
  }

  /** Ruční volba druhu tématu; zapamatuje se i pro budoucí přepočty (podle centroidu). */
  async setTopicKindManual(userId: string, topic: OverviewTopicRow, kind: 'learn' | 'fun'): Promise<void> {
    await this.#db.transaction(async (tx) => {
      await tx.query(`update overview_topics set kind = $2, kind_manual = true where id = $1`, [topic.id, kind]);
      await tx.query(`delete from topic_kind_choices where user_id = $1 and 1 - (centroid <=> $2::vector) >= $3`, [
        userId,
        vectorLiteral(topic.centroid),
        CARD_CARRY_OVER_SIMILARITY,
      ]);
      await tx.query(`insert into topic_kind_choices (user_id, label, centroid, kind) values ($1, $2, $3::vector, $4)`, [
        userId,
        topic.label,
        vectorLiteral(topic.centroid),
        kind,
      ]);
    });
  }

  async subtopics(topicIds: string[]): Promise<SubtopicRow[]> {
    if (topicIds.length === 0) return [];
    const { rows } = await this.#db.query<SubtopicRow>(
      `select id, topic_id, position, label, video_count, watch_count, share, example_video_ids
         from overview_subtopics where topic_id = any($1::uuid[]) order by topic_id, position`,
      [topicIds],
    );
    return rows;
  }

  async subtopicCentroid(topicId: string, subtopicId: string): Promise<{ label: string; centroid: number[] } | null> {
    const { rows } = await this.#db.query<{ label: string; centroid: string }>(
      `select label, centroid::text as centroid from overview_subtopics where topic_id = $1 and id = $2`,
      [topicId, subtopicId],
    );
    return rows[0] ? { label: rows[0].label, centroid: parseVector(rows[0].centroid) } : null;
  }

  /** Zhlédnutá videa tématu (volitelně jen podtématu), nejsledovanější a nejnovější napřed. */
  /** Videa jednotlivých témat (pro porovnání s novým přepočtem). */
  async topicMemberIds(topicIds: string[]): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>(topicIds.map((id) => [id, new Set<string>()]));
    if (topicIds.length === 0) return out;
    const { rows } = await this.#db.query<{ topic_id: string; video_id: string }>(
      `select topic_id, video_id from overview_topic_videos where topic_id = any($1::uuid[])`,
      [topicIds],
    );
    for (const r of rows) out.get(r.topic_id)?.add(r.video_id);
    return out;
  }

  async topicWatchedVideos(
    userId: string,
    topicId: string,
    options: { subtopicId?: string | null; offset: number; limit: number },
  ): Promise<{ total: number; items: TopicVideoRow[] }> {
    const params: unknown[] = [userId, topicId, options.subtopicId ?? null];
    const where = `tv.topic_id = $2 and ($3::uuid is null or tv.subtopic_id = $3::uuid)`;
    const total = await this.#db.query<{ n: number }>(
      `select count(*)::int as n from overview_topic_videos tv where tv.topic_id = $1 and ($2::uuid is null or tv.subtopic_id = $2::uuid)`,
      [topicId, options.subtopicId ?? null],
    );
    const { rows } = await this.#db.query<TopicVideoRow>(
      `select v.id as video_id, v.youtube_id, v.title, v.channel_name, v.thumbnail_url,
              v.current_analysis_run_id is not null as analyzed, tv.subtopic_id,
              (select count(*)::int from watch_events w where w.user_id = $1 and w.video_id = v.id) as watch_count,
              (select max(w.watched_at) from watch_events w where w.user_id = $1 and w.video_id = v.id) as last_watched_at
         from overview_topic_videos tv
         join videos v on v.id = tv.video_id
        where ${where}
        order by watch_count desc, last_watched_at desc nulls last, v.title
        offset $4 limit $5`,
      [...params, options.offset, options.limit],
    );
    return { total: total.rows[0]?.n ?? 0, items: rows };
  }

  async findTopic(userId: string, topicId: string): Promise<OverviewTopicRow | null> {
    const latest = await this.latestProfile(userId);
    return latest?.topics.find((t) => t.id === topicId) ?? null;
  }

  /** Zápisky analyzovaných videí tématu, od nejtypičtějších. */
  async topicNotes(topicId: string, limit: number): Promise<TopicNote[]> {
    const { rows } = await this.#db.query<TopicNote>(
      `select n.analysis_run_id as run_id, v.id as video_id, v.youtube_id, v.title, v.channel_name,
              n.summary, n.takeaways, n.actions, n.facts
         from overview_topic_videos tv
         join videos v on v.id = tv.video_id
         join video_notes n on n.analysis_run_id = v.current_analysis_run_id
        where tv.topic_id = $1
        order by tv.similarity desc
        limit $2`,
      [topicId, limit],
    );
    return rows;
  }

  /** Co uživatel z bodů „Vyzkoušej“ v tématu opravdu zkusil a jak to dopadlo (pro kartu). */
  async topicExperiences(userId: string, topicId: string, limit = 12): Promise<Array<{ action: string; outcome: string; title: string | null }>> {
    const { rows } = await this.#db.query<{ action: string; outcome: string; title: string | null }>(
      `select n.actions -> a.position ->> 'text' as action, a.outcome, v.title
         from action_items a
         join video_notes n on n.id = a.note_id
         join videos v on v.id = n.video_id and v.current_analysis_run_id = n.analysis_run_id
         join overview_topic_videos tv on tv.video_id = v.id and tv.topic_id = $2
        where a.user_id = $1 and a.status = 'done' and a.outcome is not null
        order by a.resolved_at desc
        limit $3`,
      [userId, topicId, limit],
    );
    return rows;
  }

  /** Zhlédnutá, ale neanalyzovaná videa tématu: nejdřív ta, ke kterým se uživatel vracel, a nejtypičtější. */
  async topicCandidates(userId: string, topicId: string, limit: number): Promise<TopicCandidate[]> {
    const { rows } = await this.#db.query<TopicCandidate>(
      `select v.id as video_id, v.youtube_id, v.title, v.channel_name, count(we.id)::int as watch_count,
              max(we.watched_at) as last_watched_at, tv.similarity
         from overview_topic_videos tv
         join videos v on v.id = tv.video_id
         join library_items li on li.video_id = v.id and li.user_id = $1
         left join watch_events we on we.video_id = v.id and we.user_id = $1
        where tv.topic_id = $2 and v.current_analysis_run_id is null
          and not exists (select 1 from analysis_runs r where r.video_id = v.id and r.status in ('queued', 'running'))
        group by v.id, tv.similarity
        order by (ln(1 + count(we.id)) * 0.15 + tv.similarity) desc
        limit $3`,
      [userId, topicId, limit],
    );
    return rows;
  }

  /** Analyzovaná videa tématu (pro seznam na kartě). */
  async topicAnalyzedVideos(topicId: string, limit: number) {
    const { rows } = await this.#db.query<{ video_id: string; youtube_id: string; title: string | null; channel_name: string | null; has_note: boolean }>(
      `select v.id as video_id, v.youtube_id, v.title, v.channel_name,
              exists (select 1 from video_notes n where n.analysis_run_id = v.current_analysis_run_id) as has_note
         from overview_topic_videos tv join videos v on v.id = tv.video_id
        where tv.topic_id = $1 and v.current_analysis_run_id is not null
        order by tv.similarity desc limit $2`,
      [topicId, limit],
    );
    return rows;
  }

  /** Průměrný počet tokenů úspěšné analýzy videa (pro odhad ceny doplnění). */
  async averageAnalysisTokens(): Promise<number | null> {
    const { rows } = await this.#db.query<{ avg: number | null }>(
      `select avg((usage_metadata->>'totalTokenCount')::numeric)::float8 as avg
         from analysis_runs where status = 'succeeded' and usage_metadata ? 'totalTokenCount'`,
    );
    return rows[0]?.avg ?? null;
  }

  async countWatchesSince(userId: string, since: Date): Promise<number> {
    const { rows } = await this.#db.query<{ n: number }>(
      `select count(*)::int as n from watch_events where user_id = $1 and watched_at >= $2`,
      [userId, since],
    );
    return rows[0]?.n ?? 0;
  }

  async videoTitles(ids: string[]): Promise<Map<string, { title: string | null; channel_name: string | null }>> {
    if (ids.length === 0) return new Map();
    const { rows } = await this.#db.query<{ id: string; title: string | null; channel_name: string | null }>(
      `select id, title, channel_name from videos where id = any($1::uuid[])`,
      [ids],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  // --- znalostní karty -------------------------------------------------------------

  async findCard(topicId: string): Promise<KnowledgeCardRow | null> {
    const { rows } = await this.#db.query<KnowledgeCardRow>(
      `select id, topic_id, label, notes_hash, notes_used, overview, principles, actions, disagreements, gaps, sources, model, created_at
         from knowledge_cards where topic_id = $1`,
      [topicId],
    );
    return rows[0] ?? null;
  }

  async listCards(userId: string): Promise<KnowledgeCardRow[]> {
    const { rows } = await this.#db.query<KnowledgeCardRow>(
      `select id, topic_id, label, notes_hash, notes_used, overview, principles, actions, disagreements, gaps, sources, model, created_at
         from knowledge_cards where user_id = $1 and topic_id is not null`,
      [userId],
    );
    return rows;
  }

  async saveCard(userId: string, topicId: string, card: KnowledgeCardInput): Promise<void> {
    await this.#db.transaction(async (tx) => {
      await tx.query(`delete from knowledge_cards where topic_id = $1`, [topicId]);
      await tx.query(
        `insert into knowledge_cards (user_id, topic_id, centroid, label, notes_hash, notes_used, overview, principles,
           actions, disagreements, gaps, sources, model, usage_metadata)
         values ($1, $2, $3::vector, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [
          userId,
          topicId,
          vectorLiteral(card.centroid),
          card.label,
          card.notesHash,
          card.notesUsed,
          card.overview,
          JSON.stringify(card.principles),
          JSON.stringify(card.actions),
          JSON.stringify(card.disagreements),
          JSON.stringify(card.gaps),
          JSON.stringify(card.sources),
          card.model,
          card.usage === undefined ? null : JSON.stringify(card.usage),
        ],
      );
    });
  }
}
