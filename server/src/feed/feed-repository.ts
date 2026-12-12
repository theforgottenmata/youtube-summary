import type { PGlite } from '@electric-sql/pglite';
import { parseVector, vectorLiteral } from '../discover/discover-repository.ts';
import type { YouTubeVideo } from '../discover/youtube.ts';

export type FeedSource = 'channel' | 'topic' | 'intent';
export type FeedStatus = 'new' | 'opened' | 'liked' | 'dismissed';

export interface ChannelStat {
  channel_key: string;
  channel_name: string | null;
  watches: number;
  /** Zhlédnutí vážená stářím (poločas 90 dní). */
  decayed: number;
  last_watched_at: Date;
  /** Průměrný podíl dokoukání (0–1) z rozšíření; null = žádná data. */
  completion: number | null;
  completion_samples: number;
}

export interface FeedChannelRow {
  channel_key: string;
  channel_id: string | null;
  channel_name: string | null;
  last_fetched_at: Date | null;
  error: string | null;
}

export interface FeedItemRow {
  id: string;
  youtube_id: string;
  source: FeedSource;
  title: string;
  channel_name: string | null;
  channel_id: string | null;
  description: string | null;
  published_at: Date | null;
  duration_s: number | null;
  view_count: number | null;
  like_count: number | null;
  thumbnail_url: string | null;
  embedding: number[] | null;
  score: number;
  score_parts: Record<string, number> | null;
  learning: boolean;
  reasons: string[];
  status: FeedStatus;
  created_at: Date;
}

export interface FeedCandidate extends Omit<YouTubeVideo, 'live'> {
  source: FeedSource;
}

export interface IntentRow {
  id: string;
  request: string;
  plan: unknown;
  picks: unknown;
  note: string | null;
  quota_used: number;
  created_at: Date;
}

export interface TopicQueryRow {
  topic_label: string;
  query: string;
  last_searched_at: Date | null;
  found: number;
}

export type GoalWeight = 1 | 2 | 3;

export interface LearningGoalRow {
  id: string;
  label: string;
  embedding: number[] | null;
  embedding_model: string | null;
  /** 1 = zajímá mě, 2 = chci víc, 3 = priorita. */
  weight: GoalWeight;
  /** Název jako dotaz (stejný model jako `embedding_model`). */
  query_embedding: number[] | null;
  source_video_id: string | null;
  created_at: Date;
}

export type GoalStepAction = 'started' | 'skipped' | 'snoozed';

const ITEM_COLUMNS = `id, youtube_id, source, title, channel_name, channel_id, description, published_at, duration_s,
  view_count::float8 as view_count, like_count::float8 as like_count, thumbnail_url, embedding::text as embedding,
  score, score_parts, learning, reasons, status, created_at`;

type RawItem = Omit<FeedItemRow, 'embedding'> & { embedding: string | null };
const toItem = (r: RawItem): FeedItemRow => ({ ...r, embedding: r.embedding ? parseVector(r.embedding) : null });

/** „UC…“ z odkazu /channel/UC…, „@handle“ z /@handle; jinak null. */
export function channelKeyFromUrl(url: string | null): string | null {
  if (!url) return null;
  const id = url.match(/youtube\.com\/channel\/(UC[\w-]{22})/);
  if (id) return id[1]!;
  const handle = url.match(/youtube\.com\/(@[\w.\-%]+)/);
  return handle ? decodeURIComponent(handle[1]!) : null;
}

export class FeedRepository {
  readonly #db: PGlite;

  constructor(db: PGlite) {
    this.#db = db;
  }

  // --- signály -------------------------------------------------------------------

  async saveProgress(userId: string, videoId: string, watchedS: number, durationS: number | null): Promise<void> {
    await this.#db.query(
      `insert into watch_progress (user_id, video_id, watched_s, duration_s) values ($1, $2, $3, $4)
       on conflict (user_id, video_id) do update set
         watched_s = greatest(watch_progress.watched_s, excluded.watched_s),
         duration_s = coalesce(excluded.duration_s, watch_progress.duration_s),
         updated_at = now()`,
      [userId, videoId, Math.round(watchedS), durationS === null ? null : Math.round(durationS)],
    );
  }

  async libraryVideoId(userId: string, youtubeId: string): Promise<string | null> {
    const { rows } = await this.#db.query<{ id: string }>(
      `select v.id from videos v join library_items li on li.video_id = v.id and li.user_id = $1 where v.youtube_id = $2`,
      [userId, youtubeId],
    );
    return rows[0]?.id ?? null;
  }

  /** Kanály z historie posledních 2 let s vahou podle stáří a mírou dokoukání. */
  async channelStats(userId: string, now: Date): Promise<ChannelStat[]> {
    const { rows } = await this.#db.query<Omit<ChannelStat, 'channel_key'> & { channel_url: string }>(
      `select v.channel_url, max(v.channel_name) as channel_name, count(*)::int as watches,
              sum(power(0.5, extract(epoch from ($2::timestamptz - we.watched_at)) / 86400 / 90))::float8 as decayed,
              max(we.watched_at) as last_watched_at,
              avg(least(1, wp.watched_s::float8 / wp.duration_s)) filter (where wp.duration_s > 0)::float8 as completion,
              count(wp.video_id) filter (where wp.duration_s > 0)::int as completion_samples
         from watch_events we
         join videos v on v.id = we.video_id
         left join watch_progress wp on wp.user_id = we.user_id and wp.video_id = we.video_id
        where we.user_id = $1 and v.channel_url is not null and coalesce(we.product, 'YouTube') <> 'YouTube Music'
          and we.watched_at >= $2::timestamptz - interval '2 years'
        group by v.channel_url`,
      [userId, now],
    );
    const merged = new Map<string, ChannelStat>();
    for (const r of rows) {
      const key = channelKeyFromUrl(r.channel_url);
      if (!key) continue;
      const prev = merged.get(key);
      if (!prev) {
        merged.set(key, { channel_key: key, channel_name: r.channel_name, watches: r.watches, decayed: r.decayed, last_watched_at: r.last_watched_at, completion: r.completion, completion_samples: r.completion_samples });
        continue;
      }
      prev.watches += r.watches;
      prev.decayed += r.decayed;
      if (r.last_watched_at > prev.last_watched_at) prev.last_watched_at = r.last_watched_at;
      if (r.completion !== null) {
        const n = prev.completion_samples + r.completion_samples;
        prev.completion = ((prev.completion ?? 0) * prev.completion_samples + r.completion * r.completion_samples) / (n || 1);
        prev.completion_samples = n;
      }
    }
    return [...merged.values()];
  }

  async channels(userId: string): Promise<Map<string, FeedChannelRow>> {
    const { rows } = await this.#db.query<FeedChannelRow>(
      `select channel_key, channel_id, channel_name, last_fetched_at, error from feed_channels where user_id = $1`,
      [userId],
    );
    return new Map(rows.map((r) => [r.channel_key, r]));
  }

  async saveChannel(userId: string, row: FeedChannelRow): Promise<void> {
    await this.#db.query(
      `insert into feed_channels (user_id, channel_key, channel_id, channel_name, last_fetched_at, error) values ($1, $2, $3, $4, $5, $6)
       on conflict (user_id, channel_key) do update set channel_id = excluded.channel_id, channel_name = excluded.channel_name,
         last_fetched_at = excluded.last_fetched_at, error = excluded.error`,
      [userId, row.channel_key, row.channel_id, row.channel_name, row.last_fetched_at, row.error],
    );
  }

  async blockedChannels(userId: string): Promise<Set<string>> {
    const { rows } = await this.#db.query<{ channel_id: string }>(`select channel_id from feed_channel_blocks where user_id = $1`, [userId]);
    return new Set(rows.map((r) => r.channel_id));
  }

  async blockChannel(userId: string, channelId: string, channelName: string | null): Promise<void> {
    await this.#db.transaction(async (tx) => {
      await tx.query(
        `insert into feed_channel_blocks (user_id, channel_id, channel_name) values ($1, $2, $3) on conflict do nothing`,
        [userId, channelId, channelName],
      );
      await tx.query(`update feed_items set status = 'dismissed', updated_at = now() where user_id = $1 and channel_id = $2 and status = 'new'`, [
        userId,
        channelId,
      ]);
    });
  }

  /** YouTube ID, která do feedu nepatří: už v knihovně (viděná) nebo zamítnutá. */
  async excludedYoutubeIds(userId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const { rows } = await this.#db.query<{ youtube_id: string }>(
      `select v.youtube_id from videos v join library_items li on li.video_id = v.id and li.user_id = $1 where v.youtube_id = any($2::text[])
       union select youtube_id from feed_items where user_id = $1 and status = 'dismissed' and youtube_id = any($2::text[])
       union select youtube_id from recommendations where user_id = $1 and status = 'dismissed' and youtube_id = any($2::text[])`,
      [userId, ids],
    );
    return new Set(rows.map((r) => r.youtube_id));
  }

  /** Doporučení k tématům z Objevuj (už s detaily z YouTube). */
  async discoverCandidates(userId: string): Promise<FeedCandidate[]> {
    const { rows } = await this.#db.query<{
      youtube_id: string; title: string; channel_name: string | null; channel_id: string | null; description: string | null;
      published_at: Date | null; duration_s: number | null; view_count: number | null; thumbnail_url: string | null;
    }>(
      `select youtube_id, title, channel_name, channel_id, description, published_at, duration_s, view_count::float8 as view_count, thumbnail_url
         from recommendations where user_id = $1 and status = 'new'`,
      [userId],
    );
    return rows.map((r) => ({
      source: 'topic',
      youtubeId: r.youtube_id,
      title: r.title,
      channelName: r.channel_name,
      channelId: r.channel_id,
      description: r.description,
      publishedAt: r.published_at ? r.published_at.toISOString() : null,
      durationS: r.duration_s,
      viewCount: r.view_count,
      likeCount: null,
      thumbnailUrl: r.thumbnail_url,
    }));
  }

  // --- položky feedu ---------------------------------------------------------------

  async existingYoutubeIds(userId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const { rows } = await this.#db.query<{ youtube_id: string }>(
      `select youtube_id from feed_items where user_id = $1 and youtube_id = any($2::text[])`,
      [userId, ids],
    );
    return new Set(rows.map((r) => r.youtube_id));
  }

  /** Vloží nové kandidáty; u existujících obnoví statistiky (zdroj „channel“ má přednost před „topic“). */
  async upsertItems(userId: string, items: FeedCandidate[]): Promise<void> {
    if (items.length === 0) return;
    await this.#db.query(
      `insert into feed_items (user_id, youtube_id, source, title, channel_name, channel_id, description, published_at,
         duration_s, view_count, like_count, thumbnail_url)
       select $1, x.youtube_id, x.source, x.title, x.channel_name, x.channel_id, x.description, x.published_at,
              x.duration_s, x.view_count, x.like_count, x.thumbnail_url
         from jsonb_to_recordset($2::jsonb) as x(youtube_id text, source text, title text, channel_name text, channel_id text,
              description text, published_at timestamptz, duration_s int, view_count bigint, like_count bigint, thumbnail_url text)
       on conflict (user_id, youtube_id) do update set
         view_count = coalesce(excluded.view_count, feed_items.view_count),
         like_count = coalesce(excluded.like_count, feed_items.like_count),
         source = case when feed_items.source = 'topic' and excluded.source = 'channel' then 'channel' else feed_items.source end,
         updated_at = now()`,
      [
        userId,
        JSON.stringify(
          items.map((i) => ({
            youtube_id: i.youtubeId,
            source: i.source,
            title: i.title,
            channel_name: i.channelName,
            channel_id: i.channelId,
            description: i.description?.slice(0, 1000) ?? null,
            published_at: i.publishedAt,
            duration_s: i.durationS,
            view_count: i.viewCount,
            like_count: i.likeCount,
            thumbnail_url: i.thumbnailUrl,
          })),
        ),
      ],
    );
  }

  async itemsNeedingEmbedding(userId: string, model: string, limit: number): Promise<Array<{ id: string; text: string }>> {
    const { rows } = await this.#db.query<{ id: string; title: string; channel_name: string | null; description: string | null }>(
      `select id, title, channel_name, description from feed_items
        where user_id = $1 and (embedding is null or embedding_model <> $2) and status <> 'dismissed' limit $3`,
      [userId, model, limit],
    );
    return rows.map((r) => ({ id: r.id, text: candidateText(r.title, r.channel_name, r.description) }));
  }

  async saveEmbeddings(model: string, items: Array<{ id: string; embedding: number[] }>): Promise<void> {
    if (items.length === 0) return;
    await this.#db.query(
      `update feed_items f set embedding = x.embedding::vector, embedding_model = $1
         from jsonb_to_recordset($2::jsonb) as x(id uuid, embedding text) where f.id = x.id`,
      [model, JSON.stringify(items.map((i) => ({ id: i.id, embedding: vectorLiteral(i.embedding) })))],
    );
  }

  /** Všechny nezamítnuté položky (pro přepočet skóre). Viděná videa vynechá. */
  async activeItems(userId: string): Promise<FeedItemRow[]> {
    const { rows } = await this.#db.query<RawItem>(
      `select ${ITEM_COLUMNS} from feed_items f
        where f.user_id = $1 and f.status <> 'dismissed'
          and not exists (select 1 from videos v join library_items li on li.video_id = v.id and li.user_id = $1 where v.youtube_id = f.youtube_id)`,
      [userId],
    );
    return rows.map(toItem);
  }

  /** Embeddingy videí, na která uživatel reagoval (👍 / 👎). */
  async feedbackVectors(userId: string): Promise<{ liked: number[][]; disliked: number[][] }> {
    const { rows } = await this.#db.query<{ status: string; embedding: string }>(
      `select status, embedding::text as embedding from feed_items
        where user_id = $1 and status in ('liked', 'dismissed') and embedding is not null
        order by updated_at desc limit 300`,
      [userId],
    );
    return {
      liked: rows.filter((r) => r.status === 'liked').map((r) => parseVector(r.embedding)),
      disliked: rows.filter((r) => r.status === 'dismissed').map((r) => parseVector(r.embedding)),
    };
  }

  async saveScores(
    items: Array<{ id: string; score: number; reasons: string[]; parts: Record<string, number>; learning: boolean }>,
  ): Promise<void> {
    if (items.length === 0) return;
    await this.#db.query(
      `update feed_items f set score = x.score, reasons = x.reasons, score_parts = x.parts, learning = x.learning
         from jsonb_to_recordset($1::jsonb) as x(id uuid, score real, reasons jsonb, parts jsonb, learning boolean) where f.id = x.id`,
      [JSON.stringify(items)],
    );
  }

  /** Úklid: staré nezhlédnuté položky (publikované před víc než `days` dny) a přebytek nad `keep`. */
  /** Úklid: nová videa kanálů po N dnech od vydání, ostatní (hledání, návody) po N dnech ve feedu; nejvýš `keep` nejlepších. */
  async prune(userId: string, days: number, keep: number): Promise<void> {
    await this.#db.query(
      `delete from feed_items where user_id = $1 and status = 'new' and (
         (source = 'channel' and published_at < now() - make_interval(days => $2))
         or created_at < now() - make_interval(days => $2)
         or id in (select id from feed_items where user_id = $1 and status = 'new' order by score desc offset $3))`,
      [userId, days, keep],
    );
  }

  async findItem(userId: string, id: string): Promise<FeedItemRow | null> {
    const { rows } = await this.#db.query<RawItem>(`select ${ITEM_COLUMNS} from feed_items where user_id = $1 and id = $2`, [userId, id]);
    return rows[0] ? toItem(rows[0]) : null;
  }

  async findItemsByYoutubeIds(userId: string, ids: string[]): Promise<FeedItemRow[]> {
    if (ids.length === 0) return [];
    const { rows } = await this.#db.query<RawItem>(
      `select ${ITEM_COLUMNS} from feed_items where user_id = $1 and youtube_id = any($2::text[])`,
      [userId, ids],
    );
    return rows.map(toItem);
  }

  async setStatus(userId: string, id: string, status: FeedStatus): Promise<boolean> {
    const res = await this.#db.query(`update feed_items set status = $3, updated_at = now() where user_id = $1 and id = $2`, [userId, id, status]);
    return (res.affectedRows ?? 0) > 0;
  }

  async lastRefresh(userId: string): Promise<Date | null> {
    const { rows } = await this.#db.query<{ at: Date | null }>(`select max(last_fetched_at) as at from feed_channels where user_id = $1`, [userId]);
    return rows[0]?.at ?? null;
  }

  // --- nastavení a hledání pro vzdělávací témata ----------------------------------

  async learnShare(userId: string): Promise<number | null> {
    const { rows } = await this.#db.query<{ learn_share: number }>(`select learn_share from feed_settings where user_id = $1`, [userId]);
    return rows[0]?.learn_share ?? null;
  }

  async saveLearnShare(userId: string, share: number): Promise<void> {
    await this.#db.query(
      `insert into feed_settings (user_id, learn_share) values ($1, $2)
       on conflict (user_id) do update set learn_share = excluded.learn_share, updated_at = now()`,
      [userId, share],
    );
  }

  async topicQueries(userId: string): Promise<TopicQueryRow[]> {
    const { rows } = await this.#db.query<TopicQueryRow>(
      `select topic_label, query, last_searched_at, found from feed_topic_queries where user_id = $1 order by created_at, query`,
      [userId],
    );
    return rows;
  }

  async saveTopicQueries(userId: string, label: string, queries: string[]): Promise<void> {
    for (const q of queries) {
      await this.#db.query(
        `insert into feed_topic_queries (user_id, topic_label, query) values ($1, $2, $3) on conflict do nothing`,
        [userId, label, q],
      );
    }
  }

  async markTopicSearched(userId: string, label: string, query: string, at: Date, found: number): Promise<void> {
    await this.#db.query(
      `update feed_topic_queries set last_searched_at = $4, found = $5 where user_id = $1 and topic_label = $2 and query = $3`,
      [userId, label, query, at, found],
    );
  }

  /** Dotazy témat, která už v přehledu nejsou (a měsíc se nepoužila: i ruční hledání u podtémat). */
  async pruneTopicQueries(userId: string, keepLabels: string[]): Promise<void> {
    await this.#db.query(
      `delete from feed_topic_queries where user_id = $1 and not (topic_label = any($2::text[]))
         and coalesce(last_searched_at, created_at) < now() - interval '30 days'`,
      [userId, keepLabels],
    );
  }

  // --- vlastní vzdělávací cíle ------------------------------------------------------

  async goals(userId: string): Promise<LearningGoalRow[]> {
    const { rows } = await this.#db.query<Omit<LearningGoalRow, 'embedding' | 'query_embedding'> & { embedding: string | null; query_embedding: string | null }>(
      `select id, label, embedding::text as embedding, query_embedding::text as query_embedding, embedding_model, weight, source_video_id, created_at
         from learning_goals where user_id = $1 order by weight desc, created_at`,
      [userId],
    );
    return rows.map((r) => ({
      ...r,
      embedding: r.embedding ? parseVector(r.embedding) : null,
      query_embedding: r.query_embedding ? parseVector(r.query_embedding) : null,
    }));
  }

  /** null, když cíl se stejným názvem už existuje. */
  async addGoal(
    userId: string,
    label: string,
    embedding: number[],
    model: string,
    options: { weight?: GoalWeight; sourceVideoId?: string | null } = {},
  ): Promise<string | null> {
    const { rows } = await this.#db.query<{ id: string }>(
      `insert into learning_goals (user_id, label, embedding, embedding_model, weight, source_video_id) values ($1, $2, $3::vector, $4, $5, $6)
       on conflict (user_id, label) do nothing returning id`,
      [userId, label, vectorLiteral(embedding), model, options.weight ?? 2, options.sourceVideoId ?? null],
    );
    return rows[0]?.id ?? null;
  }

  async setGoalWeight(userId: string, id: string, weight: GoalWeight): Promise<boolean> {
    const res = await this.#db.query(`update learning_goals set weight = $3 where user_id = $1 and id = $2`, [userId, id, weight]);
    return (res.affectedRows ?? 0) > 0;
  }

  /** Embedding videa z knihovny (název, kanál, popis) pro cíl přidaný tlačítkem u videa. */
  async videoEmbedding(videoId: string, model: string): Promise<number[] | null> {
    const { rows } = await this.#db.query<{ embedding: string }>(
      `select embedding::text as embedding from video_embeddings where video_id = $1 and model = $2`,
      [videoId, model],
    );
    return rows[0] ? parseVector(rows[0].embedding) : null;
  }

  /** Video z knihovny uživatele podle YouTube ID (pro hodnocení k cíli z rozšíření). */
  async libraryVideoByYoutubeId(userId: string, youtubeId: string): Promise<{ id: string; title: string | null } | null> {
    const { rows } = await this.#db.query<{ id: string; title: string | null }>(
      `select v.id, v.title from videos v join library_items li on li.video_id = v.id and li.user_id = $1 where v.youtube_id = $2`,
      [userId, youtubeId],
    );
    return rows[0] ?? null;
  }

  /** Podklad pro návrh názvu cíle: název, kanál a vyčištěný popis videa. */
  async videoForGoal(userId: string, videoId: string): Promise<{ title: string | null; channel_name: string | null; summary: string | null } | null> {
    const { rows } = await this.#db.query<{ title: string | null; channel_name: string | null; summary: string | null }>(
      `select v.title, v.channel_name, vd.summary
         from videos v
         join library_items li on li.video_id = v.id and li.user_id = $1
         left join video_details vd on vd.video_id = v.id
        where v.id = $2`,
      [userId, videoId],
    );
    return rows[0] ?? null;
  }

  // --- hodnocení videí u cíle --------------------------------------------------------

  async setGoalFeedback(userId: string, goalId: string, item: { youtube_id: string; title: string; embedding: number[] }, value: 1 | -1 | 0): Promise<void> {
    if (value === 0) {
      await this.#db.query(`delete from goal_video_feedback where user_id = $1 and goal_id = $2 and youtube_id = $3`, [userId, goalId, item.youtube_id]);
      return;
    }
    await this.#db.query(
      `insert into goal_video_feedback (user_id, goal_id, youtube_id, title, embedding, value) values ($1, $2, $3, $4, $5::vector, $6)
       on conflict (goal_id, youtube_id) do update set value = excluded.value, created_at = now()`,
      [userId, goalId, item.youtube_id, item.title, vectorLiteral(item.embedding), value],
    );
  }

  async goalFeedback(userId: string): Promise<Array<{ goal_id: string; youtube_id: string; title: string; embedding: number[]; value: 1 | -1 }>> {
    const { rows } = await this.#db.query<{ goal_id: string; youtube_id: string; title: string; embedding: string; value: 1 | -1 }>(
      `select goal_id, youtube_id, title, embedding::text as embedding, value from goal_video_feedback where user_id = $1 order by created_at desc`,
      [userId],
    );
    return rows.map((r) => ({ ...r, embedding: parseVector(r.embedding) }));
  }

  /** Dotazy k cíli se znovu navrhnou (s 👍 videi jako příklady). */
  async deleteTopicQueriesFor(userId: string, label: string): Promise<void> {
    await this.#db.query(`delete from feed_topic_queries where user_id = $1 and topic_label = $2`, [userId, label]);
  }

  // --- krok k cíli ----------------------------------------------------------------

  async addStepEvent(userId: string, goalId: string, youtubeId: string, action: GoalStepAction): Promise<void> {
    await this.#db.query(
      `insert into goal_step_events (user_id, goal_id, youtube_id, action) values ($1, $2, $3, $4)`,
      [userId, goalId, youtubeId, action],
    );
  }

  /** Videa, která uživatel u cíle přeskočil nebo už pustil (znovu se nenabízí). */
  async usedStepVideos(userId: string): Promise<Array<{ goal_id: string; youtube_id: string }>> {
    const { rows } = await this.#db.query<{ goal_id: string; youtube_id: string }>(
      `select distinct goal_id, youtube_id from goal_step_events where user_id = $1 and action in ('started', 'skipped')`,
      [userId],
    );
    return rows;
  }

  /** Cíle odložené „dnes ne“ od `since`. */
  async snoozedGoals(userId: string, since: Date): Promise<Set<string>> {
    const { rows } = await this.#db.query<{ goal_id: string }>(
      `select distinct goal_id from goal_step_events where user_id = $1 and action = 'snoozed' and created_at >= $2`,
      [userId, since],
    );
    return new Set(rows.map((r) => r.goal_id));
  }

  /** Za posledních `since`: kolik kroků uživatel pustil a kolik z nich opravdu zhlédl (rozšíření). */
  async stepProgress(userId: string, since: Date): Promise<Map<string, { started: number; watched: number }>> {
    const { rows } = await this.#db.query<{ goal_id: string; started: number; watched: number }>(
      `select e.goal_id, count(distinct e.youtube_id)::int as started,
              count(distinct e.youtube_id) filter (where exists (
                select 1 from watch_events we join videos v on v.id = we.video_id
                 where we.user_id = $1 and v.youtube_id = e.youtube_id and we.watched_at >= e.created_at))::int as watched
         from goal_step_events e
        where e.user_id = $1 and e.action = 'started' and e.created_at >= $2
        group by e.goal_id`,
      [userId, since],
    );
    return new Map(rows.map((r) => [r.goal_id, { started: r.started, watched: r.watched }]));
  }

  async saveGoalQueryEmbedding(id: string, embedding: number[]): Promise<void> {
    await this.#db.query(`update learning_goals set query_embedding = $2::vector where id = $1`, [id, vectorLiteral(embedding)]);
  }

  async saveGoalEmbedding(id: string, embedding: number[], model: string): Promise<void> {
    // Změna modelu: dotazový embedding taky zastaral, dopočítá se znovu.
    await this.#db.query(`update learning_goals set embedding = $2::vector, embedding_model = $3, query_embedding = null where id = $1`, [id, vectorLiteral(embedding), model]);
  }

  async deleteGoal(userId: string, id: string): Promise<boolean> {
    const res = await this.#db.query(`delete from learning_goals where user_id = $1 and id = $2`, [userId, id]);
    return (res.affectedRows ?? 0) > 0;
  }

  // --- přání -----------------------------------------------------------------------

  async saveIntent(userId: string, row: Omit<IntentRow, 'id' | 'created_at'> & { model: string | null }): Promise<IntentRow> {
    const { rows } = await this.#db.query<IntentRow>(
      `insert into intent_searches (user_id, request, plan, picks, note, model, quota_used) values ($1, $2, $3, $4, $5, $6, $7)
       returning id, request, plan, picks, note, quota_used, created_at`,
      [userId, row.request, JSON.stringify(row.plan), JSON.stringify(row.picks), row.note, row.model, row.quota_used],
    );
    return rows[0]!;
  }

  async listIntents(userId: string, limit: number): Promise<IntentRow[]> {
    const { rows } = await this.#db.query<IntentRow>(
      `select id, request, plan, picks, note, quota_used, created_at from intent_searches where user_id = $1 order by created_at desc limit $2`,
      [userId, limit],
    );
    return rows;
  }
}

export function candidateText(title: string, channelName: string | null, description: string | null): string {
  return [title, channelName ? `Kanál: ${channelName}` : null, description?.slice(0, 300)].filter(Boolean).join('\n');
}
