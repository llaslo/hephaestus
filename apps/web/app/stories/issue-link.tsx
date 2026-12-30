import type { Story } from "@hephaestus/core";

/** A link to the GitHub issue a story was published as. */
export const IssueLink = ({ issue }: { issue: Story }) => <a href={`https://github.com/${issue.repo}/issues/${issue.number}`}>{issue.repo}#{issue.number}</a>;
