import { useState, useEffect, useRef, useCallback, memo } from "react";
import SearchInput from "./SearchInput";
import { Post } from "../types/post";
import { isImage, parsePermalink } from "../utils/parser";
import { decode } from "he";
import LinkFlairText from "./LinkFlairText";
import AuthorFlairText from "./AuthorFlairText";
import Thumbnail from "./Thumbnail";
import SelfTextHtml from "./SelfTextHtml";
import PostStats from "./PostStats";
import PostPreview from "./PostPreview";
import { searchSortOptions } from "../utils/sortOptions";
import { timeOptions } from "../utils/timeOptions";
import PostGallery from "./PostGallery";
import SecureMedia from "./SecureMedia";
import SecureMediaEmbed from "./SecureMediaEmbed";
import ExternalLink from "./ExternalLink";
import ArrowIcon from "../static/ArrowIcon";
import HomeIcon from "../static/HomeIcon";
import { Subreddit } from "../types/subreddit";
import SubredditCard from "./SubredditCard";
import { RedditApiClient } from "../api/RedditApiClient";
import CreatedEditedLabel from "./CreatedEditedLabel";
import SegmentedControl from "./SegmentedControl";
import Masonry from "./Masonry";
import { useMobileDetection } from "../utils/useMobileDetection";
import CrosspostFrame from "./CrosspostFrame";

export interface SearchPageProps {
  query: string;
  sort: string;
  time: string;
  subreddit: string;
}

const SearchPage: React.FC<SearchPageProps> = memo(({ query, sort: initialSort, time: initialTime, subreddit }) => {
  document.title = `${decodeURIComponent(query)} - Reddit Search!`;

  const [userQuery, setUserQuery] = useState<string>(query);
  const [posts, setPosts] = useState<Post[]>([]);
  const [searchSubreddits, setSearchSubreddits] = useState<Subreddit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [sort, setSort] = useState<string>(initialSort);
  const [time, setTime] = useState<string>(initialTime);
  const [numColumns, setNumColumns] = useState(3);
  const observer = useRef<IntersectionObserver | null>(null);
  const sentinel = useRef<HTMLDivElement | null>(null);

  const isMobile = useMobileDetection();

  const fetchPosts = useCallback(() => {
    if (!cursor || !hasMore || !userQuery || !subreddit) return;

    RedditApiClient.getPosts({
      subreddit,
      query: decodeURIComponent(userQuery),
      cursor,
      sort,
      time,
    })
      .then(({ items, nextCursor }) => {
        setPosts((prevPosts) => [...prevPosts, ...items]);
        setCursor(nextCursor);
        setHasMore(!!nextCursor);
      });
  }, [userQuery, cursor, hasMore, sort, subreddit, time]);

  const fetchSubredditSuggestions = useCallback(() => {
    if (userQuery.trim() !== "") {
      RedditApiClient.searchSubreddits(decodeURIComponent(userQuery), 4)
        .then(setSearchSubreddits)
        .catch(() => setSearchSubreddits([]));
    } else {
      setSearchSubreddits([]);
    }
  }, [userQuery]);

  useEffect(() => {
    fetchSubredditSuggestions();
  }, [userQuery, fetchSubredditSuggestions]);

  useEffect(() => {
    setUserQuery(query);
  }, [query]);

  useEffect(() => {
    setPosts([]);
    setCursor(null);
    setHasMore(!!subreddit);

    if (userQuery && subreddit) {
      RedditApiClient.getPosts({
        subreddit,
        query: decodeURIComponent(userQuery),
        sort,
        time,
      })
        .then(({ items, nextCursor }) => {
          setPosts(items);
          setCursor(nextCursor);
          setHasMore(!!nextCursor);
        });
    }
  }, [userQuery, sort, time, subreddit]);

  useEffect(() => {
    if (observer.current) observer.current.disconnect();

    const options = {
      root: null,
      rootMargin: "20px",
      threshold: 1.0,
    };

    observer.current = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && hasMore) {
        fetchPosts();
      }
    }, options);

    if (sentinel.current && cursor && hasMore) {
      observer.current.observe(sentinel.current);
    }
    return () => observer.current?.disconnect();
  }, [fetchPosts, hasMore, cursor]);

  const filterOptions = [
    { label: "Sort by", options: searchSortOptions },
    { label: "Time", options: timeOptions },
  ];

  // `media` is the post itself, or a crosspost's parent, whose media the crosspost often lacks.
  const renderMedia = (media: Post) =>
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
          />
        ) : null}
      </div>
    ) : media.preview ? (
      <PostPreview preview={media.preview} />
    ) : media.url_overridden_by_dest && isImage(media.url_overridden_by_dest) ? (
      <img
        src={media.url_overridden_by_dest}
        alt="url_overridden_by_dest"
        className="mt-4 flex justify-center items-center max-w-full max-h-125 mx-auto border rounded-sm p-2 object-contain"
      />
    ) : (
      <Thumbnail thumbnail={media.thumbnail || ""} />
    );

  return (
    <div className="dark:bg-custom-black dark:text-white min-h-screen">
      <div className="max-w-[95vw] mx-auto relative py-4">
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
            <h1 className="text-gray-500 font-bold text-lg mr-1 whitespace-nowrap">Search Results</h1>
          </ol>
          <div className="search-input">
            <SearchInput initialSearchInSubreddit={!!subreddit} currentSubreddit={subreddit} />
          </div>
        </nav>

        <div className="mb-2 font-medium text-gray-400">
          {subreddit ? "Showing archived posts for " : "Showing communities matching "}
          <span className="font-semibold italic">{decodeURIComponent(userQuery)}</span>
          {subreddit && " in "}
          {subreddit ? (
            <a href={`/r/${subreddit}`} className="text-blue-500 hover:underline">
              r/{subreddit}
            </a>
          ) : null}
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
        </div>

        {searchSubreddits.length > 0 && !subreddit && (
          <div className="my-2 w-full">
            <div className="font-semibold mb-2">Subreddits</div>
            {searchSubreddits.slice(0, 4).map((subreddit, index) => (
              <SubredditCard key={index} subreddit={subreddit} />
            ))}
          </div>
        )}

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

        {!subreddit && (
          <p className="my-5 text-sm text-gray-500 dark:text-gray-400">
            Arctic Shift keyword search requires a subreddit. Choose a community above, then search within it.
          </p>
        )}

        {subreddit && <div className="font-semibold mt-5 mb-2">Posts</div>}

        {subreddit && (
          <Masonry columns={isMobile ? 1 : numColumns}>
            {posts.map((post) => (
              <a
                href={parsePermalink(post.permalink)}
                onClick={(event) => {
                  if (!event.defaultPrevented) RedditApiClient.rememberSelectedPost(post);
                }}
                key={post.id}
                className="block bg-slate-200 dark:bg-neutral-800 shadow-md rounded-xl p-2 w-full mx-auto prose prose-sm text-gray-700 dark:text-gray-300 prose-headings:font-semibold prose-headings:text-xl"
              >
                <div>
                  <div className="flex items-center space-x-2">
                    <div
                      onClick={(e) => {
                        e.preventDefault();
                        window.location.href = `/user/${post.author}`;
                      }}
                    >
                      <h3 className="font-semibold text-blue-400">{post.author}</h3>
                    </div>
                    <AuthorFlairText
                      author_flair_richtext={post.author_flair_richtext}
                      author_flair_text={post.author_flair_text}
                      author_flair_background_color={post.author_flair_background_color}
                    />
                  </div>
                  <div className="flex items-center gap-2 p-1 w-fit my-1">
                    <img
                      src={
                        post.sr_detail?.community_icon?.length! > 1
                          ? post.sr_detail?.community_icon.replace("&amp;", "&")
                          : post.sr_detail?.icon_img?.length! > 1
                            ? post.sr_detail?.icon_img.replace("&amp;", "&")
                            : post.sr_detail?.header_img?.length! > 1
                              ? post.sr_detail?.header_img.replace("&amp;", "&")
                              : "/fallback_reddit_icon.png"
                      }
                      className="w-6 h-6 rounded-full"
                    />
                    <div
                      onClick={(e) => {
                        e.preventDefault();
                        window.location.href = `/${post.subreddit_name_prefixed}`;
                      }}
                      className="text-gray-500 text-sm font-semibold dark:text-white"
                    >
                      {post.subreddit_name_prefixed}
                    </div>
                  </div>
                  <CreatedEditedLabel created={post.created} edited={post.edited} />
                  <div className="block mt-2 group">
                    <h2 className="text-lg font-semibold my-1 dark:text-white group-hover:underline">
                      {decode(post.title)}
                    </h2>
                    <LinkFlairText
                      link_flair_richtext={post.link_flair_richtext}
                      link_flair_text={post.link_flair_text}
                      link_flair_background_color={post.link_flair_background_color}
                    />
                  </div>
                </div>
                <div
                  className={`${
                    post.thumbnail === "spoiler" || post.thumbnail === "nsfw" || post.over_18 ? "blur-sm" : ""
                  }`}
                >
                  {post.crosspost_parent_list?.[0] ? (
                    <CrosspostFrame parent={post.crosspost_parent_list[0]}>
                      {renderMedia(post.crosspost_parent_list[0])}
                    </CrosspostFrame>
                  ) : (
                    renderMedia(post)
                  )}
                  {post.selftext_html && <SelfTextHtml selftext_html={post.selftext_html} truncateLines={10} />}
                  {post.url_overridden_by_dest && post.post_hint === "link" && (
                    <ExternalLink url_overridden_by_dest={post.url_overridden_by_dest} />
                  )}
                  <PostStats score={post.score} num_comments={post.num_comments} />
                </div>
              </a>
            ))}
          </Masonry>
        )}
        <div ref={sentinel} className="h-1"></div>
      </div>
    </div>
  );
});

export default SearchPage;
