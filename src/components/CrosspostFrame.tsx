import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Post } from "../types/post";
import { parsePermalink } from "../utils/parser";

type CrosspostFrameProps = {
  parent: Post;
  children: ReactNode;
};

// Cards are wrapped in a link to the crosspost, so the label navigates in code rather than nesting an <a>.
const CrosspostFrame = ({ parent, children }: CrosspostFrameProps) => {
  const navigate = useNavigate();

  return (
    <div className="px-3 pt-2 pb-1 rounded-md border-2 border-gray-300 dark:border-gray-600 bg-white dark:bg-neutral-900">
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          navigate(parsePermalink(parent.permalink));
        }}
        className="text-xs text-gray-500 dark:text-gray-400 hover:underline"
      >
        Crossposted from{" "}
        <span className="font-semibold text-gray-700 dark:text-gray-200">{parent.subreddit_name_prefixed}</span> by u/
        {parent.author}
      </button>
      {children}
    </div>
  );
};

export default CrosspostFrame;
