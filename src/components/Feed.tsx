import { useCallback, useEffect, useState, useRef, memo, useMemo } from "react";
import type { SyntheticEvent } from "react";
import { decode } from "he";
import SearchInput from "./SearchInput";
import { parsePermalink, isImage, getPostType, getGalleryImageUrl, isRedditImagePlaceholder } from "../utils/parser";
import { Post } from "../types/post";
import { Subreddit, SubredditRules } from "../types/subreddit";
import AuthorFlairText from "./AuthorFlairText";
import LinkFlairText from "./LinkFlairText";
import { FetchImage } from "../utils/image";
import Thumbnail from "./Thumbnail";
import SubredditInfo from "./SubredditInfo";
import SubredditIcon from "./SubredditIcon";
import SelfTextHtml from "./SelfTextHtml";
import PostStats from "./PostStats";
import PostPreview from "./PostPreview";
import CreatedEditedLabel from "./CreatedEditedLabel";
import { postTypeOptions, resolveTimeForSort, timeOptionsForSort } from "../utils/timeOptions";
import { subredditSortOptions } from "../utils/sortOptions";
import SecureMediaEmbed from "./SecureMediaEmbed";
import SecureMedia from "./SecureMedia";
import PostGallery from "./PostGallery";
import ExternalLink from "./ExternalLink";
import HomeIcon from "../static/HomeIcon";
import ArrowIcon from "../static/ArrowIcon";
import PollData from "./PollData";
import { RedditApiClient } from "../api/RedditApiClient";
import { useNavigate, useParams } from "react-router-dom";
import SegmentedControl from "./SegmentedControl";
import BackToTopButton from "./BackToTopButton";
import TopPosterStatusBar from "./TopPosterStatusBar";
import Masonry from "./Masonry";
import { useMobileDetection } from "../utils/useMobileDetection";
import PostStickied from "./PostStickied";
import CrosspostFrame from "./CrosspostFrame";
import { isRecentStickied, prioritizeStickied, STICKIED_MAX_AGE_MS } from "../utils/stickied";

const NUM_TOP_POSTERS = 6;

export interface FeedProps {
  subreddit: string;
  initialTime: string;
  initialSort: string;
}

type FeedPost = Post & { mediaUnavailable?: boolean };

const Feed: React.FC<FeedProps> = memo(({ subreddit, initialTime, initialSort }) => {
  const params = useParams();
  const navigate = useNavigate();

  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [recentStickiedPosts, setRecentStickiedPosts] = useState<FeedPost[]>([]);
  const [now, setNow] = useState(Date.now);
  const [subredditInfo, setSubredditInfo] = useState<Subreddit>();
  const [subredditRules, setSubredditRules] = useState<SubredditRules[]>([]);
  const [sort, setSort] = useState<string>(params.sort || initialSort);
  const [time, setTime] = useState<string>(resolveTimeForSort(params.sort || initialSort, initialTime));
  const [postTypeFilter, setPostTypeFilter] = useState<string>("all");
  const [numColumns, setNumColumns] = useState(3);
  const sentinel = useRef<HTMLDivElement>(null);
  const checkedMedia = useRef(new WeakSet<Post>());
  const [isStarred, setIsStarred] = useState<boolean>(
    localStorage.getItem("reddit-lite-starred")?.includes(subreddit) || false,
  );
  const [topPosters, setTopPosters] = useState<[string, number][]>([]);

  const isMobile = useMobileDetection();

  const hideUnavailableMedia = useCallback((post: Post) => {
    const keepPost = post.poll_data || post.selftext?.trim() || post.selftext_html?.trim();
    const updateUnavailableMedia = (previous: FeedPost[]) => {
      if (!keepPost) return previous.filter((item) => item.id !== post.id);
      return previous.map((item) => item.id === post.id ? { ...item, mediaUnavailable: true } : item);
    };
    setPosts(updateUnavailableMedia);
    setRecentStickiedPosts(updateUnavailableMedia);
  }, []);

  const checkUnavailableMedia = async (event: SyntheticEvent<HTMLDivElement>, post: FeedPost) => {
    if (post.gallery_data && post.media_metadata) return;
    if (post.mediaUnavailable || post.poll_data || checkedMedia.current.has(post)) return;
    if (!(event.target instanceof HTMLImageElement) || !isRedditImagePlaceholder(event.target)) return;

    const postType = getPostType(post);
    const hasText = post.selftext?.trim() || post.selftext_html?.trim();
    if (hasText && postType !== "image" && postType !== "gallery") return;

    const originalUrls = post.gallery_data?.items.map(({ media_id }) => getGalleryImageUrl(media_id, post.media_metadata))
      ?? [post.url_overridden_by_dest || post.url];
    if (!originalUrls.length || !originalUrls.every((url) => url?.startsWith("https://i.redd.it/"))) return;
    if (post.gallery_data && !Array.from(event.currentTarget.querySelectorAll("img")).every(isRedditImagePlaceholder)) {
      return;
    }

    checkedMedia.current.add(post);
    const missing = await Promise.all(originalUrls.map((url) =>
      fetch(url, { method: "HEAD", redirect: "error" })
        .then(({ status }) => status === 404 || status === 410)
        .catch(() => false),
    ));

    if (missing.every(Boolean)) hideUnavailableMedia(post);
  };

  // `media` may be a crosspost's parent, whose media the crosspost itself often lacks;
  // `owner` is the feed post that gets hidden if that media turns out to be gone.
  const renderMedia = (media: Post, owner: FeedPost) =>
    media.secure_media_embed?.content || media.secure_media_embed?.media_domain_url ? (
      <SecureMediaEmbed
        url_overridden_by_dest={media.url_overridden_by_dest}
        {...media.secure_media_embed}
      />
    ) : media.secure_media ? (
      <SecureMedia {...media.secure_media} />
    ) : media.media_metadata ? (
      <div className="relative mt-2">
        {media.gallery_data ? (
          <PostGallery
            galleryData={media.gallery_data}
            mediaMetadata={media.media_metadata}
            post={media}
            onAllImagesDeleted={() => hideUnavailableMedia(owner)}
          />
        ) : null}
      </div>
    ) : media.preview ? (
      <PostPreview preview={media.preview} />
    ) : media.url_overridden_by_dest ? (
      isImage(media.url_overridden_by_dest) ? (
        <img
          src={media.url_overridden_by_dest}
          alt="url_overridden_by_dest"
          className="mt-4 max-w-full max-h-125 mx-auto rounded-lg"
        />
      ) : (
        <FetchImage url={media.url_overridden_by_dest} />
      )
    ) : (
      <Thumbnail thumbnail={media.thumbnail || ""} />
    );

  const filteredPosts = useMemo(() => {
    const orderedPosts = prioritizeStickied(posts, recentStickiedPosts, now);
    if (postTypeFilter === "all") {
      return orderedPosts;
    }
    return orderedPosts.filter((post) => getPostType(post) === postTypeFilter);
  }, [posts, recentStickiedPosts, postTypeFilter, now]);

  useEffect(() => {
    const currentTime = Date.now();
    const expirations = [...posts, ...recentStickiedPosts]
      .filter((post) => isRecentStickied(post, now))
      .map((post) => post.created_utc * 1000 + STICKIED_MAX_AGE_MS);
    if (!expirations.length) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, Math.min(...expirations) - currentTime));
    return () => window.clearTimeout(timer);
  }, [posts, recentStickiedPosts, now]);

  useEffect(() => {
    const authorCounts: { [key: string]: number } = {};
    filteredPosts.forEach((post) => {
      authorCounts[post.author] = (authorCounts[post.author] || 0) + 1;
    });

    const sortedAuthors = Object.entries(authorCounts).sort(([, countA], [, countB]) => countB - countA);
    setTopPosters(sortedAuthors.slice(0, NUM_TOP_POSTERS));
  }, [filteredPosts]);

  useEffect(() => {
    navigate(`/r/${subreddit}/${sort}/?t=${time}`);
  }, [sort, time, subreddit, navigate]);

  useEffect(() => {
    const target = sentinel.current;
    if (!target) return;

    const controller = new AbortController();
    const { signal } = controller;
    let cursor: string | null = null;
    let loading = false;

    setPosts([]);
    setRecentStickiedPosts([]);
    const coversRecent = sort === "newest" && time !== "hour";
    const loadPins = (before?: number) => {
      RedditApiClient.getRecentStickiedPosts(subreddit, before, signal)
        .then((items) => {
          if (!signal.aborted) {
            setRecentStickiedPosts(items);
            setNow(Date.now());
          }
        })
        .catch(() => { /* RedditApiClient reports request failures. */ });
    };
    if (!coversRecent) loadPins();

    const loadPage = async () => {
      loading = true;
      try {
        const { items, nextCursor } = await RedditApiClient.getPosts({ subreddit, sort, time, cursor, signal });
        if (signal.aborted) return;

        if (coversRecent && !cursor && nextCursor) loadPins(Number(nextCursor));
        setNow(Date.now());
        setPosts((previous) => {
          const existingIds = new Set(previous.map((post) => post.id));
          return [...previous, ...items.filter((post) => !existingIds.has(post.id))];
        });
        observer.unobserve(target);
        if (nextCursor && nextCursor !== cursor) observer.observe(target);
        cursor = nextCursor;
      } catch {
        // RedditApiClient reports request failures.
      } finally {
        loading = false;
      }
    };

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!signal.aborted && entry.isIntersecting && !loading) void loadPage();
      },
      { rootMargin: "0px 0px 400px" },
    );
    void loadPage();

    return () => {
      controller.abort();
      observer.disconnect();
    };
  }, [subreddit, sort, time]);

  useEffect(() => {
    RedditApiClient.getSubreddit(subreddit).then(setSubredditInfo);

    RedditApiClient.getSubredditRules(subreddit).then(setSubredditRules);

    document.title = `🤖 ${subreddit}`;
  }, [subreddit]);

  const toggleSubredditStar = () => {
    let starredSubreddits: string[] = JSON.parse(localStorage.getItem("reddit-lite-starred") || "[]");

    const subredditIndex = starredSubreddits.indexOf(subreddit);
    if (subredditIndex !== -1) {
      starredSubreddits.splice(subredditIndex, 1);
    } else {
      starredSubreddits.push(subreddit);
    }

    localStorage.setItem("reddit-lite-starred", JSON.stringify(starredSubreddits));

    setIsStarred(!isStarred);
  };

  const filterOptions = [
    { label: "Sort by", options: subredditSortOptions },
    { label: "Time", options: timeOptionsForSort(sort) },
  ];

  return (
    <div className="dark:bg-custom-black dark:text-white">
      <div className={`max-w-[95vw] mx-auto relative py-4 ${topPosters.length ? "md:pb-12" : ""}`}>
        <nav aria-label="Breadcrumb" className="flex items-center justify-between mb-5">
          <ol className="flex items-center gap-1 text-sm text-gray-600">
            <li>
              <a href="/" className="block transition hover:text-gray-700">
                <span className="sr-only">Home</span>
                <HomeIcon />
              </a>
            </li>
            <li className="rtl:rotate-180">
              <ArrowIcon />
            </li>
            <button
              onClick={toggleSubredditStar}
              className={`text-yellow-400 dark:text-yellow-200 focus:outline-none mr-1 ${
                isStarred ? "text-yellow-500" : ""
              }`}
            >
              {isStarred ? "⭐" : "☆"}
            </button>
            {<SubredditIcon community_icon={subredditInfo?.community_icon} icon_img={subredditInfo?.icon_img} />}
            <h1 className="text-gray-500 dark:text-white font-bold text-lg tracking-wide">{subreddit}</h1>
          </ol>
          <div className="search-input">
            <SearchInput />
          </div>
        </nav>
        <div className="mb-2">
          {subredditInfo && <SubredditInfo subreddit={subredditInfo} rules={subredditRules} />}
        </div>
        <div className="mb-4 flex flex-wrap gap-3">
          {filterOptions.map((optionGroup, index) =>
            (
              <div className="flex items-center overflow-x-auto hide-scrollbar" key={index}>
                <label className="mr-2 font-medium text-xs text-gray-700 dark:text-gray-300">{optionGroup.label}</label>
                <SegmentedControl
                  options={optionGroup.options}
                  currentValue={optionGroup.label === "Sort by" ? sort : time}
                  onChange={(value) => {
                    switch (optionGroup.label) {
                      case "Sort by":
                        setSort(value);
                        setTime((currentTime) => resolveTimeForSort(value, currentTime));
                        break;
                      case "Time":
                        setTime(value);
                        break;
                    }
                  }}
                  label={optionGroup.label}
                />
              </div>
            ),
          )}
          <div className="flex items-center overflow-x-auto hide-scrollbar">
            <label className="mr-2 font-medium text-xs text-gray-700 dark:text-gray-300">Post Type</label>
            <SegmentedControl
              options={postTypeOptions}
              currentValue={postTypeFilter}
              onChange={(value) => setPostTypeFilter(value)}
              label="Post Type"
            />
          </div>
        </div>
        {!isMobile && (
          <div className="flex items-center gap-2.5 shrink-0 mb-4 w-full justify-start">
            <label htmlFor="columns" className="text-[11px] font-medium text-zinc-600 uppercase tracking-wide">
              Cols
            </label>
            <input
              id="columns"
              type="range"
              min="1"
              max="5"
              value={numColumns}
              onChange={(e) => setNumColumns(Number(e.target.value))}
              className="w-20 h-0.75 bg-zinc-800 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:bg-blue-400 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:shadow-[0_0_6px_rgba(96,165,250,0.5)]"
            />
            <span className="text-xs font-mono text-zinc-400 w-4 text-center tabular-nums">{numColumns}</span>
          </div>
        )}
        <Masonry columns={isMobile ? 1 : numColumns}>
          {filteredPosts.map((post) => (
            <div
              key={post.id}
              className="bg-slate-200 dark:bg-neutral-800 shadow-md rounded-xl p-2 w-full mx-auto prose prose-sm text-gray-700 dark:text-gray-300 prose-headings:font-semibold prose-headings:text-xl"
            >
              <div>
                <PostStickied post={post} />
                <div className="flex items-center space-x-2 mb-2">
                  <img
                    src={
                      post.sr_detail?.community_icon?.length! > 1
                        ? post.sr_detail?.community_icon.replace(/&amp;/g, "&")
                        : post.sr_detail?.icon_img?.length! > 1
                          ? post.sr_detail?.icon_img.replace(/&amp;/g, "&")
                          : post.sr_detail?.header_img?.length! > 1
                            ? post.sr_detail?.header_img.replace(/&amp;/g, "&")
                            : "/fallback_reddit_icon.png"
                    }
                    alt={post.author}
                    className="w-6 h-6 rounded-full bg-gray-300 dark:bg-gray-600"
                  />
                  <a href={`/user/${post.author}`}>
                    <h3 className="text-blue-500 font-semibold whitespace-nowrap hover:underline">{post.author}</h3>
                  </a>
                  <AuthorFlairText
                    author_flair_richtext={post.author_flair_richtext}
                    author_flair_text={post.author_flair_text}
                    author_flair_background_color={post.author_flair_background_color}
                  />
                </div>
                <CreatedEditedLabel created={post.created} edited={post.edited} />

                <a
                  href={parsePermalink(post.permalink)}
                  onClick={() => RedditApiClient.rememberSelectedPost(post)}
                  className="block mt-2 group"
                >
                  <h2 className="text-lg font-bold dark:text-white group-hover:underline">
                    {decode(post.title)}
                  </h2>
                  <LinkFlairText
                    link_flair_richtext={post.link_flair_richtext}
                    link_flair_text={post.link_flair_text}
                    link_flair_background_color={post.link_flair_background_color}
                  />
                  <div
                    onLoadCapture={(event) => void checkUnavailableMedia(event, post)}
                    className={`mt-3 ${
                      post.thumbnail === "spoiler" || post.thumbnail === "nsfw" || post.over_18 ? "blur-sm" : ""
                    }`}
                  >
                    {post.mediaUnavailable ? null : post.crosspost_parent_list?.[0] ? (
                      <CrosspostFrame parent={post.crosspost_parent_list[0]}>
                        {renderMedia(post.crosspost_parent_list[0], post)}
                      </CrosspostFrame>
                    ) : (
                      renderMedia(post, post)
                    )}

                    {post.poll_data && <PollData poll_data={post.poll_data} />}

                    {post.selftext_html?.trim() ? (
                      <SelfTextHtml selftext_html={post.selftext_html} truncateLines={10} />
                    ) : post.mediaUnavailable && post.selftext ? (
                      <p className="whitespace-pre-wrap">{post.selftext}</p>
                    ) : null}

                    {post.url_overridden_by_dest && post.post_hint === "link" && (
                      <ExternalLink url_overridden_by_dest={post.url_overridden_by_dest} />
                    )}

                    <PostStats score={post.score} num_comments={post.num_comments} />
                  </div>
                </a>
              </div>
            </div>
          ))}
        </Masonry>
        <div ref={sentinel} className="h-1"></div> <BackToTopButton />
        <TopPosterStatusBar topPosters={topPosters} />
      </div>
    </div>
  );
});

export default Feed;
