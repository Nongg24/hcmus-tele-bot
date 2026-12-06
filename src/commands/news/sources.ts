import type { NewsCategory } from "../../types";

export interface NewsSourceConfig {
  category: NewsCategory;
  tag: string;
  label: string;
  shortLabel: string;
  humanUrl: string;
  crawlUrl: string;
  format: "wp-json" | "rss" | "fit-html";
  summarize: boolean;
}

export const NEWS_SOURCES: readonly NewsSourceConfig[] = [
  {
    category: "hcmus",
    tag: "Thông tin SV - HCMUS",
    label: "Thông tin dành cho sinh viên (HCMUS)",
    shortLabel: "Thông tin SV",
    humanUrl: "https://hcmus.edu.vn/category/dao-tao/dai-hoc/thong-tin-danh-cho-sinh-vien",
    crawlUrl:
      "https://hcmus.edu.vn/wp-json/wp/v2/posts?categories=3&per_page=10&_fields=title,link,content,date_gmt",
    format: "wp-json",
    summarize: true,
  },
  {
    category: "tintuc",
    tag: "Tin tức chung - HCMUS",
    label: "Tin tức chung - HCMUS",
    shortLabel: "Tin tức chung",
    humanUrl: "https://hcmus.edu.vn/category/tin-tuc/",
    crawlUrl:
      "https://hcmus.edu.vn/wp-json/wp/v2/posts?categories=1&per_page=10&_fields=title,link,content,date_gmt",
    format: "wp-json",
    summarize: true,
  },
  {
    category: "ctda",
    tag: "CLC/APCS - CTĐA@HCMUS",
    label: "Chương trình Đề án (CLC/APCS) - CTĐA@HCMUS",
    shortLabel: "CLC/APCS",
    humanUrl: "https://www.ctda.hcmus.edu.vn/vi/thong-bao/",
    crawlUrl:
      "https://www.ctda.hcmus.edu.vn/wp-json/wp/v2/posts?per_page=10&_fields=title,link,content,date_gmt",
    format: "wp-json",
    summarize: true,
  },
  {
    category: "lichthi",
    tag: "Lịch thi - PKTĐBCL",
    label: "Lịch thi - Phòng khảo thí",
    shortLabel: "Lịch thi",
    humanUrl: "https://ktdbcl.hcmus.edu.vn/index.php/cong-tac-kh-o-thi/l-ch-thi-h-c-ky",
    crawlUrl:
      "https://ktdbcl.hcmus.edu.vn/index.php/cong-tac-kh-o-thi/l-ch-thi-h-c-ky?format=feed&type=rss",
    format: "rss",
    summarize: false,
  },
  {
    category: "thongbao",
    tag: "Thông báo - PKTĐBCL",
    label: "Thông báo - Phòng khảo thí",
    shortLabel: "TB Khảo thí",
    humanUrl: "https://ktdbcl.hcmus.edu.vn/index.php/thong-bao",
    crawlUrl: "https://ktdbcl.hcmus.edu.vn/index.php/thong-bao?format=feed&type=rss",
    format: "rss",
    summarize: false,
  },
  {
    category: "fit",
    tag: "FIT@HCMUS",
    label: "Khoa CNTT - FIT@HCMUS",
    shortLabel: "Khoa CNTT",
    humanUrl: "https://www.fit.hcmus.edu.vn/tin-tuc",
    crawlUrl: "https://www.fit.hcmus.edu.vn/tin-tuc",
    format: "fit-html",
    summarize: true,
  },
];

export const SOURCE_BY_CATEGORY = Object.fromEntries(
  NEWS_SOURCES.map((source) => [source.category, source]),
) as Record<NewsCategory, NewsSourceConfig>;
