import type { PGlite } from '@electric-sql/pglite';

export const vectorLiteral = (v: number[]) => `[${v.join(',')}]`;
/** pgvector vrací text „[0.1,0.2,…]“. */
export const parseVector = (text: string): number[] => JSON.parse(text) as number[];

export interface HistoryVideo {
  video_id: string;
  title: string;
  channel_name: string | null;
  embedding: number[];
  watch_count: number;
  recent_count: number;
  last_watched_at: Date;
}

export interface TopicInput {
  label: string;
  queries: string[];
  weight: number;
  recentShare: number;
  videoCount: number;
  centroid: number[];
  exampleVideoIds: string[];
}

export interface TopicRow {
  id: string;
  position: number;
  label: string;
  queries: string[];
  weight: number;
  recent_share: number;
  video_count: number;
  centroid: number[];
  example_video_ids: string[];
}

export interface ProfileRow {
  id: string;
  window_days: number | null;
  model: string;
  videos_used: number;
  labeled_by: string;
  created_at: Date;
}

export interface RecommendationInput {
  topicId: string;
  youtubeId: string;
  title: string;
  channelName: string | null;
  channelId: string | null;
  description: string | null;
  publishedAt: string | null;
  durationS: number | null;
  viewCount: number | null;
  thumbnailUrl: string | null;
  score: number;
  reasonVideoId: string | null;
}

export interface RecommendationRow {
  id: string;
  topic_id: string | null;
  youtube_id: string;
  title: string;
  channel_name: string | null;
  published_at: Date | null;
  duration_s: number | null;
  view_count: number | null;
  thumbnail_url: string | null;
  score: number;
  status: string;
  reason_video_id: string | null;
  reason_title: string | null;
  library_video_id: string | null;
}

export interface TopicLibraryVideo {
  topic_id: string;
  video_id: string;
  youtube_id: string;
  title: string | null;
  channel_name: string | null;
  thumbnail_url: string | null;
  analyzed: boolean;
}

/** Dotazy pro Objevuj (oddělené od hlavního repozitáře kvůli přehlednosti). */
/** Postgres neuloží znak \0 do textu (ani přes JSON); v popisech z YouTube se občas objeví. */
const withoutNul = (text: string) => text.replaceAll('\u0000', '');

export class DiscoverRepository {
  readonly #db: PGlite;

  constructor(db: PGlite) {
    this.#db = db;
  }

  // --- embeddingy názvů videí -----------------------------------------------------

  /** Videa v knihovně s názvem, která embedding názvu nemají (nebo se změnil text/model). */
  async listVideosNeedingEmbedding(model: string, limit: number) {
    const { rows } = await this.#db.query<{ video_id: string; content: string; content_hash: string }>(
      `with docs as (
         select v.id as video_id, concat_ws(E'\\n', v.title, 'Kanál: ' || v.channel_name, vd.summary) as content
           from videos v
           left join video_details vd on vd.video_id = v.id
          where v.title is not null and exists (select 1 from library_items li where li.video_id = v.id)
       )
       select d.video_id, d.content, md5(d.content) as content_hash
         from docs d left join video_embeddings e on e.video_id = d.video_id
        where e.video_id is null or e.model <> $1 or e.content_hash <> md5(d.content)
        limit $2`,
      [model, limit],
    );
    return rows;
  }

  /** Videa z knihovny, ke kterým se ještě nestahoval popis a štítky (nejdřív nejsledovanější). */
  async listVideosNeedingDetails(limit: number) {
    const { rows } = await this.#db.query<{ video_id: string; youtube_id: string }>(
      `with w as (select video_id, count(*) as n from watch_events group by video_id)
       select v.id as video_id, v.youtube_id
         from videos v
         left join video_details vd on vd.video_id = v.id
         left join w on w.video_id = v.id
        where v.title is not null
          and exists (select 1 from library_items li where li.video_id = v.id)
          and (vd.video_id is null
               -- délka, datum vydání a zhlédnutí se dřív neukládaly: dotáhnout u videí zhlédnutých
               -- za posledních 30 dní; nejvýš jednou denně (YouTube údaj někdy neuvede)
               or (vd.available and (vd.duration_s is null or vd.published_at is null)
                   and vd.fetched_at < now() - interval '1 day'
                   and exists (select 1 from watch_events we where we.video_id = v.id and we.watched_at >= now() - interval '30 days')))
        order by coalesce(w.n, 0) desc, v.created_at desc, v.id
        limit $1`,
      [limit],
    );
    return rows;
  }

  async saveVideoDetails(
    items: Array<{ videoId: string; available: boolean; categoryId: string | null; tags: string[]; description: string | null; summary: string | null; durationS?: number | null; publishedAt?: string | null; viewCount?: number | null }>,
  ) {
    if (items.length === 0) return;
    await this.#db.query(
      `insert into video_details (video_id, available, category_id, tags, description, summary, duration_s, published_at, view_count)
       select x.video_id, x.available, x.category_id, coalesce(x.tags, '[]'::jsonb), x.description, x.summary, x.duration_s, x.published_at, x.view_count
         from jsonb_to_recordset($1::jsonb) as x(video_id uuid, available boolean, category_id text, tags jsonb, description text, summary text,
                                                 duration_s int, published_at timestamptz, view_count bigint)
       on conflict (video_id) do update set available = excluded.available, category_id = excluded.category_id, tags = excluded.tags,
         description = excluded.description, summary = excluded.summary, duration_s = excluded.duration_s,
         published_at = excluded.published_at, view_count = excluded.view_count, fetched_at = now()`,
      [
        JSON.stringify(
          items.map((i) => ({
            video_id: i.videoId,
            available: i.available,
            category_id: i.categoryId,
            tags: i.tags.map(withoutNul),
            description: i.description === null ? null : withoutNul(i.description),
            summary: i.summary === null ? null : withoutNul(i.summary),
            duration_s: i.durationS ?? null,
            published_at: i.publishedAt ?? null,
            view_count: i.viewCount ?? null,
          })),
        ),
      ],
    );
  }

  async videoDetailsStats(userId: string): Promise<{ fetched: number; total: number }> {
    const { rows } = await this.#db.query<{ fetched: number; total: number }>(
      `select count(vd.video_id)::int as fetched, count(*)::int as total
         from library_items li join videos v on v.id = li.video_id
         left join video_details vd on vd.video_id = v.id
        where li.user_id = $1 and v.title is not null`,
      [userId],
    );
    return rows[0] ?? { fetched: 0, total: 0 };
  }

  async saveVideoEmbeddings(model: string, items: Array<{ videoId: string; contentHash: string; embedding: number[] }>) {
    if (items.length === 0) return;
    await this.#db.query(
      `insert into video_embeddings (video_id, model, content_hash, embedding)
       select x.video_id, $1, x.content_hash, x.embedding::vector
         from jsonb_to_recordset($2::jsonb) as x(video_id uuid, content_hash text, embedding text)
       on conflict (video_id) do update set model = excluded.model, content_hash = excluded.content_hash,
         embedding = excluded.embedding, created_at = now()`,
      [model, JSON.stringify(items.map((i) => ({ video_id: i.videoId, content_hash: i.contentHash, embedding: vectorLiteral(i.embedding) })))],
    );
  }

  async videoEmbeddingStats(userId: string, model: string): Promise<{ embedded: number; total: number }> {
    const { rows } = await this.#db.query<{ embedded: number; total: number }>(
      `select count(e.video_id) filter (where e.model = $2)::int as embedded, count(*)::int as total
         from library_items li join videos v on v.id = li.video_id
         left join video_embeddings e on e.video_id = v.id
        where li.user_id = $1 and v.title is not null`,
      [userId, model],
    );
    return rows[0] ?? { embedded: 0, total: 0 };
  }

  // --- profil zájmů -------------------------------------------------------------

  /** Zhlédnutá videa s embeddingem názvu, bez videí sledovaných jen v YouTube Music. */
  /** `since` = jen zhlédnutí od tohoto okamžiku (aktuální zájmy); `recent_count` = posledních 7 dní. */
  async listHistoryVideos(userId: string, model: string, now: Date, since: Date | null = null): Promise<HistoryVideo[]> {
    const { rows } = await this.#db.query<Omit<HistoryVideo, 'embedding'> & { embedding: string }>(
      `select v.id as video_id, v.title, v.channel_name, e.embedding::text as embedding,
              count(*)::int as watch_count,
              count(*) filter (where we.watched_at >= $3::timestamptz - interval '7 days')::int as recent_count,
              max(we.watched_at) as last_watched_at
         from watch_events we
         join videos v on v.id = we.video_id
         join video_embeddings e on e.video_id = v.id and e.model = $2
        where we.user_id = $1 and coalesce(we.product, 'YouTube') <> 'YouTube Music'
          and ($4::timestamptz is null or we.watched_at >= $4::timestamptz)
        group by v.id, v.title, v.channel_name, e.embedding`,
      [userId, model, now, since],
    );
    return rows.map((r) => ({ ...r, embedding: parseVector(r.embedding) }));
  }

  async saveProfile(
    userId: string,
    model: string,
    videosUsed: number,
    labeledBy: string,
    topics: TopicInput[],
    windowDays: number | null = null,
  ): Promise<string> {
    return this.#db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `insert into interest_profiles (user_id, model, videos_used, labeled_by, window_days) values ($1, $2, $3, $4, $5) returning id`,
        [userId, model, videosUsed, labeledBy, windowDays],
      );
      const profileId = rows[0]!.id;
      for (const [position, t] of topics.entries()) {
        await tx.query(
          `insert into interest_topics (profile_id, position, label, queries, weight, recent_share, video_count, centroid, example_video_ids)
           values ($1, $2, $3, $4, $5, $6, $7, $8::vector, $9)`,
          [profileId, position, t.label, JSON.stringify(t.queries), t.weight, t.recentShare, t.videoCount, vectorLiteral(t.centroid), JSON.stringify(t.exampleVideoIds)],
        );
      }
      // Starší profily nejsou potřeba; doporučení z nich přijdou o téma (set null).
      await tx.query(`delete from interest_profiles where user_id = $1 and id <> $2`, [userId, profileId]);
      return profileId;
    });
  }

  async latestProfile(userId: string): Promise<{ profile: ProfileRow; topics: TopicRow[] } | null> {
    const { rows } = await this.#db.query<ProfileRow>(
      `select id, model, videos_used, labeled_by, window_days, created_at from interest_profiles where user_id = $1 order by created_at desc limit 1`,
      [userId],
    );
    const profile = rows[0];
    if (!profile) return null;
    const topics = await this.#db.query<Omit<TopicRow, 'centroid'> & { centroid: string }>(
      `select id, position, label, queries, weight, recent_share, video_count, centroid::text as centroid, example_video_ids
         from interest_topics where profile_id = $1 order by position`,
      [profile.id],
    );
    return { profile, topics: topics.rows.map((t) => ({ ...t, centroid: parseVector(t.centroid) })) };
  }

  async videoTitles(ids: string[]): Promise<Map<string, { title: string | null; channel_name: string | null }>> {
    if (ids.length === 0) return new Map();
    const { rows } = await this.#db.query<{ id: string; title: string | null; channel_name: string | null }>(
      `select id, title, channel_name from videos where id = any($1::uuid[])`,
      [ids],
    );
    return new Map(rows.map((r) => [r.id, r]));
  }

  async videoEmbeddings(ids: string[], model: string): Promise<Map<string, number[]>> {
    if (ids.length === 0) return new Map();
    const { rows } = await this.#db.query<{ video_id: string; embedding: string }>(
      `select video_id, embedding::text as embedding from video_embeddings where video_id = any($1::uuid[]) and model = $2`,
      [ids, model],
    );
    return new Map(rows.map((r) => [r.video_id, parseVector(r.embedding)]));
  }

  /** Videa z knihovny nejbližší tématu: přednostně analyzovaná (dají se prohledávat). */
  async libraryForTopics(userId: string, topicIds: string[], perTopic: number): Promise<TopicLibraryVideo[]> {
    if (topicIds.length === 0) return [];
    const { rows } = await this.#db.query<TopicLibraryVideo>(
      `select x.* from interest_topics t
         cross join lateral (
           select t.id as topic_id, v.id as video_id, v.youtube_id, v.title, v.channel_name, v.thumbnail_url,
                  v.current_analysis_run_id is not null as analyzed
             from video_embeddings e
             join videos v on v.id = e.video_id
             join library_items li on li.video_id = v.id and li.user_id = $1
            where v.current_analysis_run_id is not null
            order by e.embedding <=> t.centroid
            limit $3
         ) x
        where t.id = any($2::uuid[])`,
      [userId, topicIds, perTopic],
    );
    return rows;
  }

  /** Počet zhlédnutí od daného okamžiku (zda má smysl profil obnovit). */
  async countWatchesSince(userId: string, since: Date): Promise<number> {
    const { rows } = await this.#db.query<{ n: number }>(
      `select count(*)::int as n from watch_events where user_id = $1 and watched_at >= $2`,
      [userId, since],
    );
    return rows[0]?.n ?? 0;
  }

  // --- doporučení ----------------------------------------------------------------

  /** YouTube ID, která nedoporučovat: už v knihovně nebo dřív zamítnutá/otevřená. */
  async excludedYoutubeIds(userId: string, youtubeIds: string[]): Promise<Set<string>> {
    if (youtubeIds.length === 0) return new Set();
    const { rows } = await this.#db.query<{ youtube_id: string }>(
      `select v.youtube_id from videos v join library_items li on li.video_id = v.id and li.user_id = $1
        where v.youtube_id = any($2::text[])
       union
       select youtube_id from recommendations where user_id = $1 and status <> 'new' and youtube_id = any($2::text[])`,
      [userId, youtubeIds],
    );
    return new Set(rows.map((r) => r.youtube_id));
  }

  /** Nahradí nové (neotevřené) doporučení; zamítnutá a otevřená zůstávají, aby se nevracela. */
  async replaceRecommendations(userId: string, items: RecommendationInput[]): Promise<number> {
    return this.#db.transaction(async (tx) => {
      await tx.query(`delete from recommendations where user_id = $1 and status = 'new'`, [userId]);
      if (items.length === 0) return 0;
      const res = await tx.query(
        `insert into recommendations (user_id, topic_id, youtube_id, title, channel_name, channel_id, description,
           published_at, duration_s, view_count, thumbnail_url, score, reason_video_id)
         select $1, x.topic_id, x.youtube_id, x.title, x.channel_name, x.channel_id, x.description,
                x.published_at, x.duration_s, x.view_count, x.thumbnail_url, x.score, x.reason_video_id
           from jsonb_to_recordset($2::jsonb) as x(topic_id uuid, youtube_id text, title text, channel_name text,
                channel_id text, description text, published_at timestamptz, duration_s int, view_count bigint,
                thumbnail_url text, score real, reason_video_id uuid)
         on conflict (user_id, youtube_id) do nothing`,
        [
          userId,
          JSON.stringify(
            items.map((i) => ({
              topic_id: i.topicId,
              youtube_id: i.youtubeId,
              title: i.title,
              channel_name: i.channelName,
              channel_id: i.channelId,
              description: i.description,
              published_at: i.publishedAt,
              duration_s: i.durationS,
              view_count: i.viewCount,
              thumbnail_url: i.thumbnailUrl,
              score: i.score,
              reason_video_id: i.reasonVideoId,
            })),
          ),
        ],
      );
      return res.affectedRows ?? 0;
    });
  }

  async listRecommendations(userId: string): Promise<RecommendationRow[]> {
    const { rows } = await this.#db.query<RecommendationRow>(
      `select r.id, r.topic_id, r.youtube_id, r.title, r.channel_name, r.published_at, r.duration_s, r.view_count,
              r.thumbnail_url, r.score, r.status, r.reason_video_id, rv.title as reason_title,
              lv.id as library_video_id
         from recommendations r
         left join videos rv on rv.id = r.reason_video_id
         left join videos lv on lv.youtube_id = r.youtube_id
          and exists (select 1 from library_items li where li.video_id = lv.id and li.user_id = $1)
        where r.user_id = $1 and r.status <> 'dismissed'
        order by r.score desc`,
      [userId],
    );
    return rows;
  }

  async findRecommendation(userId: string, id: string): Promise<{ id: string; youtube_id: string } | null> {
    const { rows } = await this.#db.query<{ id: string; youtube_id: string }>(
      `select id, youtube_id from recommendations where user_id = $1 and id = $2`,
      [userId, id],
    );
    return rows[0] ?? null;
  }

  async setRecommendationStatus(userId: string, id: string, status: 'dismissed' | 'opened'): Promise<boolean> {
    const res = await this.#db.query(`update recommendations set status = $3 where user_id = $1 and id = $2`, [userId, id, status]);
    return (res.affectedRows ?? 0) > 0;
  }
}
