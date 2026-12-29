import { toast } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { Comment } from "../types/comment";
import { Post } from "../types/post";
import { Subreddit, SubredditRules } from "../types/subreddit";
import { UserProfile } from "../types/user";
import { isRecentStickied, STICKIED_MAX_AGE_MS } from "../utils/stickied";

const ARCTIC_SHIFT_BASE_URL = "https://arctic-shift.photon-reddit.com";
const DEFAULT_PAGE_SIZE = 50;
const TOP_SCAN_SEGMENTS = 10;
const TOP_SCAN_CONCURRENCY = 3;
const TOP_SCAN_REQUESTS_PER_SEGMENT = 14;
const TOP_SCAN_MAX_WINDOW = 30 * 24 * 60 * 60;
const TOP_RESULT_LIMIT = 100;

type QueryValue = string | number | boolean | null | undefined;

type ArcticShiftResponse<T> = {
  data: T[];
};

export type ArcticShiftPage<T> = {
  items: T[];
  nextCursor: string | null;
};

type CommentTreeItem = {
  kind: string;
  data: Comment;
};

type ArcticShiftRuleGroup = {
  rules: Array<SubredditRules & { description?: string }>;
};

type GetPostsOptions = {
  signal?: AbortSignal;
  subreddit?: string;
  author?: string;
  query?: string;
  cursor?: string | null;
  time?: string;
  sort?: string;
  limit?: number;
};

type ScoredPostRef = {
  id: string;
  score: number;
  created_utc: number;
};

type ArcticShiftUser = {
  author: string;
  _meta?: {
    post_karma?: number;
    comment_karma?: number;
    total_karma?: number;
  };
};

export class ArcticShiftError extends Error {
  constructor(public readonly status: number) {
    super(`Arctic Shift request failed with status ${status}`);
  }
}

export class RedditApiClient {
  private static readonly pending = new Map<string, Promise<unknown[]>>();
  private static readonly selectedPostKey = "reddit-lite-selected-post";

  private static rateLimited = false;
  private static toastShown = false;
  private static readonly TOAST_TIMEOUT = 3000;

  private static isDarkMode() {
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  private static buildUrl(path: string, params: Record<string, QueryValue> = {}) {
    const url = new URL(path, ARCTIC_SHIFT_BASE_URL);

    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    });

    return url.toString();
  }

  private static readSession<T>(key: string): T | undefined {
    try {
      const saved = sessionStorage.getItem(key);
      if (saved) {
        const { expires, value } = JSON.parse(saved);
        if (expires > Date.now()) return value;
        sessionStorage.removeItem(key);
      }
    } catch {
      // Storage is optional. A cache miss simply uses the API.
    }
  }

  private static saveSession(key: string, value: unknown, ttl: number) {
    try {
      sessionStorage.setItem(key, JSON.stringify({ value, expires: Date.now() + ttl }));
    } catch {
      // Storage may be disabled or full.
    }
  }

  private static request<T>(
    path: string,
    params: Record<string, QueryValue> = {},
    errorDisplay: "toast" | "inline" = "toast",
  ): Promise<T[]> {
    const url = this.buildUrl(path, params);
    const cacheMetadata = path === "/api/subreddits/rules" ||
      (path === "/api/subreddits/search" && !!params.subreddit);
    if (cacheMetadata) {
      const cached = this.readSession<T[]>(url);
      if (Array.isArray(cached)) return Promise.resolve(cached);
    }

    const pending = this.pending.get(url);
    if (pending) return pending as Promise<T[]>;

    const request = this.fetchData<T>(url, errorDisplay)
      .then((items) => {
        if (cacheMetadata && items.length) this.saveSession(url, items, 10 * 60_000);
        return items;
      })
      .finally(() => this.pending.delete(url));
    this.pending.set(url, request);
    return request;
  }

  private static async fetchData<T>(url: string, errorDisplay: "toast" | "inline"): Promise<T[]> {
    try {
      const response = await fetch(url, {
        cache: errorDisplay === "inline" ? "no-cache" : "default",
        headers: {
          accept: "application/json",
        },
      });

      if (!response.ok) {
        this.rateLimited = response.status === 429;
        throw new ArcticShiftError(response.status);
      }

      this.rateLimited = false;
      const payload = (await response.json()) as ArcticShiftResponse<T>;
      return payload.data ?? [];
    } catch (error) {
      if (errorDisplay === "inline") throw error;
      const message = error instanceof ArcticShiftError && error.status === 429
        ? "Arctic Shift rate limit exceeded. Please retry in a few minutes."
        : "Arctic Shift is unavailable. Please try again later.";
      this.debounceAlert(message);
      throw error;
    }
  }

  private static page<T extends { created_utc: number }>(
    items: T[],
    rawItems: Array<{ created_utc: number }>,
    limit: number,
  ): ArcticShiftPage<T> {
    const lastItem = rawItems[rawItems.length - 1];
    return {
      items,
      nextCursor: rawItems.length === limit && lastItem ? String(lastItem.created_utc) : null,
    };
  }

  private static isPlaceholderText(value?: string | null) {
    if (!value) return false;

    const normalized = value
      .replace(/<[^>]*>/g, "")
      .replace(/&(?:#39|apos);/g, "'")
      .trim()
      .toLowerCase();

    return /^\[\s*(?:deleted|removed(?: by [^\]]+)?)\s*\]$/.test(normalized);
  }

  private static isRemovedPost(post: Post) {
    return (
      this.isPlaceholderText(post.title) ||
      this.isPlaceholderText(post.selftext) ||
      this.isPlaceholderText(post.selftext_html) ||
      this.isPlaceholderText(post.body_html)
    );
  }

  private static afterForTime(time: string): number | undefined {
    const durations: Record<string, number> = {
      hour: 60 * 60,
      day: 24 * 60 * 60,
      week: 7 * 24 * 60 * 60,
      month: 30 * 24 * 60 * 60,
      year: 365 * 24 * 60 * 60,
    };
    const duration = durations[time];
    return duration ? Math.floor(Date.now() / 1000) - duration : undefined;
  }

  // Scan across segment boundaries in one request when traffic is light.
  // On busy feeds retain the per-segment budget so older posts get sampled.
  private static async scanWindowByScore(options: GetPostsOptions): Promise<string[]> {
    const now = Math.floor(Date.now() / 1000);
    const start = this.afterForTime(options.time ?? "all") ?? now - TOP_SCAN_MAX_WINDOW;
    const segment = Math.ceil((now - start) / TOP_SCAN_SEGMENTS);
    const scores = new Map<string, number>();
    const scanPage = async (after: number, before: number) => {
      options.signal?.throwIfAborted();
      const items = await this.request<ScoredPostRef>("/api/posts/search", {
        subreddit: options.subreddit,
        author: options.author,
        after,
        before,
        sort: "desc",
        limit: "auto",
        fields: "id,score,created_utc",
      });
      items.forEach((item) => scores.set(item.id, item.score));
      // The smallest full auto page contains 100 posts.
      const oldest = items[items.length - 1]?.created_utc;
      return items.length >= 100 && oldest < before ? oldest : after;
    };

    // Small feeds can cross several segments in one page. Switch to bounded
    // parallel scans only when one page covers less than a segment.
    let before = now;
    while (before > start) {
      const next = await scanPage(start, before);
      const dense = before - next < segment;
      before = next;
      if (dense) break;
    }

    if (before > start) {
      let nextSegment = Math.ceil((before - start) / segment) - 1;
      let stopped = false;
      const scanRemaining = async () => {
        while (!stopped && nextSegment >= 0) {
          const index = nextSegment--;
          const after = start + index * segment;
          let cursor = Math.min(before, after + segment);
          for (let page = 0; page < TOP_SCAN_REQUESTS_PER_SEGMENT && cursor > after && !stopped; page += 1) {
            cursor = await scanPage(after, cursor);
          }
        }
      };
      try {
        await Promise.all(Array.from({ length: TOP_SCAN_CONCURRENCY }, scanRemaining));
      } catch (error) {
        stopped = true;
        throw error;
      }
    }

    return [...scores]
      .sort(([, leftScore], [, rightScore]) => rightScore - leftScore)
      .map(([id]) => id);
  }

  /**
   * Returns the whole ranking in one page. Paging it would mean either holding
   * the scan between calls or re-running it per page, so the feed takes the top
   * slice up front and stops there.
   */
  private static async getTopPosts(options: GetPostsOptions): Promise<ArcticShiftPage<Post>> {
    const ranking = (await this.scanWindowByScore(options)).slice(0, TOP_RESULT_LIMIT);
    options.signal?.throwIfAborted();

    if (ranking.length === 0) {
      return { items: [], nextCursor: null };
    }

    const posts = await this.request<Post>("/api/posts/ids", { ids: ranking.join(","), md2html: true });
    const postsById = new Map(posts.map((post) => [post.id, post]));

    return {
      items: ranking
        .map((id) => postsById.get(id))
        .filter((post): post is Post => !!post && !this.isRemovedPost(post)),
      nextCursor: null,
    };
  }

  static async getPosts(options: GetPostsOptions): Promise<ArcticShiftPage<Post>> {
    // Ranking a keyword search would need the same multi-request scan, but
    // those run on Arctic Shift's 5 requests/minute limit — fall back to time.
    if (options.sort === "top" && !options.query) {
      return this.getTopPosts(options);
    }

    const limit = options.limit ?? DEFAULT_PAGE_SIZE;
    const isAscending = options.sort === "oldest";
    const items = await this.request<Post>("/api/posts/search", {
      subreddit: options.subreddit,
      author: options.author,
      query: options.query,
      before: isAscending ? undefined : options.cursor,
      after: isAscending
        ? options.cursor ?? this.afterForTime(options.time ?? "all")
        : this.afterForTime(options.time ?? "all"),
      sort: isAscending ? "asc" : "desc",
      limit,
      md2html: true,
    });
    const visibleItems = items.filter((post) => !this.isRemovedPost(post));

    return this.page(visibleItems, items, limit);
  }

  static async getRecentStickiedPosts(subreddit: string, before?: number, signal?: AbortSignal): Promise<Post[]> {
    const now = Date.now();
    const after = Math.floor((now - STICKIED_MAX_AGE_MS) / 1000);
    const pinned: Post[] = [];

    // The newest feed may already cover part or all of the last 24 hours.
    if (before !== undefined && before <= after) return [];
    while (true) {
      signal?.throwIfAborted();
      const items = await this.request<Post>("/api/posts/search", {
        subreddit, after, before, sort: "desc", limit: 100, md2html: true,
      });
      pinned.push(...items.filter((post) => isRecentStickied(post, now) && !this.isRemovedPost(post)));
      const oldest = items[items.length - 1]?.created_utc;
      if (items.length < 100 || oldest === undefined || oldest <= after || (before !== undefined && oldest >= before)) break;
      before = oldest;
    }

    return [...new Map(pinned.map((post) => [post.id, post])).values()];
  }

  // Card links navigate to a new document. Carry just the selected post across
  // that navigation, with a short expiry for abandoned clicks.
  static rememberSelectedPost(post: Post) {
    this.saveSession(this.selectedPostKey, post, 60_000);
  }

  static async getPost(postId: string): Promise<Post | undefined> {
    const selected = this.readSession<Post>(this.selectedPostKey);
    if (selected?.id === postId && selected.title && !this.isRemovedPost(selected)) {
      // StrictMode can start the same navigation twice in one turn.
      queueMicrotask(() => {
        try {
          sessionStorage.removeItem(this.selectedPostKey);
        } catch {
          // A blocked storage write should not prevent rendering.
        }
      });
      return selected;
    }

    const posts = await this.request<Post>("/api/posts/ids", {
      ids: postId,
      md2html: true,
    }, "inline");
    return posts.find((post) => !this.isRemovedPost(post));
  }

  static async getCommentTree(postId: string, commentId?: string): Promise<Comment[]> {
    const tree = await this.request<CommentTreeItem>("/api/comments/tree", {
      link_id: postId,
      parent_id: commentId,
      limit: 9999,
      md2html: true,
    }, "inline");

    return tree.filter((item) => item.kind === "t1").map((item) => item.data);
  }

  static async getUserComments(username: string): Promise<Post[]> {
    const comments = await this.request<Comment>("/api/comments/search", {
      author: username,
      limit: 100,
      sort: "desc",
      md2html: true,
    });
    const visibleComments = (comments as unknown as Array<Post & { link_id?: string }>)
      .filter((comment) => !this.isRemovedPost(comment));
    const postIds = [...new Set(visibleComments
      .filter((comment) => !comment.link_title)
      .map((comment) => comment.link_id?.replace(/^t3_/, ""))
      .filter((id): id is string => !!id))];

    if (postIds.length === 0) return visibleComments;

    try {
      // The comments page contains at most 100 posts, within the 500-ID limit.
      const posts = await this.request<Pick<Post, "id" | "title">>("/api/posts/ids", {
        ids: postIds.join(","),
        fields: "id,title",
      });
      const titles = new Map(posts.map((post) => [post.id, post.title]));

      return visibleComments.map((comment) => ({
        ...comment,
        link_title: comment.link_title || titles.get(comment.link_id?.replace(/^t3_/, "") ?? ""),
      }));
    } catch {
      return visibleComments;
    }
  }

  static async getSubreddit(name: string): Promise<Subreddit | undefined> {
    const subreddits = await this.request<Subreddit>("/api/subreddits/search", {
      subreddit: name,
      limit: 1,
    });
    return subreddits[0];
  }

  static async searchSubreddits(query: string, limit = 6): Promise<Subreddit[]> {
    return this.request<Subreddit>("/api/subreddits/search", {
      subreddit_prefix: query.replace(/^r\//i, ""),
      limit,
    });
  }

  static async getSubredditRules(name: string): Promise<SubredditRules[]> {
    const groups = await this.request<ArcticShiftRuleGroup>("/api/subreddits/rules", {
      subreddits: name,
    });

    return (groups[0]?.rules ?? []).map((rule) => ({
      ...rule,
      description: rule.description ?? "",
    }));
  }

  static async getUser(username: string): Promise<UserProfile | null> {
    const users = await this.request<ArcticShiftUser>("/api/users/search", {
      author: username,
      limit: 1,
    });
    const user = users[0];

    if (!user) return null;

    return {
      awardee_karma: 0,
      awarder_karma: 0,
      icon_img: "",
      link_karma: user._meta?.post_karma ?? 0,
      total_karma: user._meta?.total_karma ?? 0,
      name: user.author,
      snoovatar_img: "",
      comment_karma: user._meta?.comment_karma ?? 0,
    };
  }

  static isRateLimited(): boolean {
    return this.rateLimited;
  }

  private static debounceAlert(message: string): void {
    if (this.toastShown) return;

    this.toastShown = true;

    const darkMode = this.isDarkMode();
    toast.error(message, {
      position: "top-center",
      autoClose: this.TOAST_TIMEOUT,
      style: {
        backgroundColor: darkMode ? "#333" : "#fff",
        borderRadius: "0.5rem",
        color: darkMode ? "#fff" : "#000",
        fontSize: "0.9rem",
      },
    });

    setTimeout(() => {
      this.toastShown = false;
    }, this.TOAST_TIMEOUT);
  }
}
