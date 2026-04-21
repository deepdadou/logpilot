#!/usr/bin/env node

const LogAggregator = require('../src/index.js');

const args = process.argv.slice(2);
const command = args[0];

const aggregator = new LogAggregator();

async function main() {
  try {
    switch (command) {
      case 'tail':
        if (!args[1]) {
          console.error('Usage: log-agg tail <source>');
          console.error('Sources: file:<path>, docker:<container>, k8s:<pod>, journald:<service>');
          process.exit(1);
        }
        await aggregator.tail(args[1]);
        break;

      case 'search':
        if (!args[1]) {
          console.error('Usage: log-agg search <pattern>');
          process.exit(1);
        }
        const searchOptions = parseSearchOptions(args);
        await aggregator.search(args[1], searchOptions);
        break;

      case 'aggregate':
        const aggOptions = parseAggregateOptions(args);
        await aggregator.aggregate(aggOptions);
        break;

      case 'filter':
        const filterOptions = parseFilterOptions(args);
        await aggregator.filter(filterOptions);
        break;

      case 'export':
        const exportOptions = parseExportOptions(args);
        await aggregator.exportLogs(exportOptions);
        break;

      case 'alert':
        if (!args[1] || !args[1].startsWith('--pattern')) {
          console.error('Usage: logpilot alert --pattern <text> [--source <source>] [--sound] [--script <path>]');
          console.error('Example: logpilot alert --pattern "ERROR" --source docker:myapp --sound');
          process.exit(1);
        }
        const alertOptions = parseAlertOptions(args);
        await aggregator.alert(alertOptions);
        break;

      case 'list':
      case 'ls':
        await aggregator.listSources();
        break;

      case 'help':
      case '--help':
      case '-h':
        showHelp();
        break;

      case 'version':
      case '--version':
      case '-v':
        showVersion();
        break;

      default:
        console.error(`Unknown command: ${command}`);
        showHelp();
        process.exit(1);
    }
  } catch (error) {
    console.error(`Error: ${error.message}`);
    process.exit(1);
  }
}

function parseSearchOptions(args) {
  const options = { sources: [] };
  for (let i = 2; i < args.length; i++) {
    if (args[i] === '--source' && args[i + 1]) {
      options.sources.push(args[i + 1]);
      i++;
    } else if (args[i] === '--limit' && args[i + 1]) {
      options.limit = parseInt(args[i + 1]);
      i++;
    } else if (args[i] === '--since' && args[i + 1]) {
      options.since = args[i + 1];
      i++;
    }
  }
  return options;
}

function parseAggregateOptions(args) {
  const options = { sources: [] };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--source' && args[i + 1]) {
      options.sources.push(args[i + 1]);
      i++;
    } else if (args[i] === '--follow' || args[i] === '-f') {
      options.follow = true;
    }
  }
  return options;
}

function parseFilterOptions(args) {
  const options = { level: 'info', sources: [] };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--level' && args[i + 1]) {
      options.level = args[i + 1];
      i++;
    } else if (args[i] === '--source' && args[i + 1]) {
      options.sources.push(args[i + 1]);
      i++;
    } else if (args[i] === '--limit' && args[i + 1]) {
      options.limit = parseInt(args[i + 1]);
      i++;
    }
  }
  return options;
}

function parseExportOptions(args) {
  const options = { format: 'json', output: null, sources: [] };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--format' && args[i + 1]) {
      options.format = args[i + 1];
      i++;
    } else if (args[i] === '--output' && args[i + 1]) {
      options.output = args[i + 1];
      i++;
    } else if (args[i] === '--source' && args[i + 1]) {
      options.sources.push(args[i + 1]);
      i++;
    }
  }
  return options;
}

function parseAlertOptions(args) {
  const options = { sources: [], sound: true, script: null, pattern: null };
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--pattern' && args[i + 1]) {
      options.pattern = args[i + 1];
      i++;
    } else if (args[i] === '--source' && args[i + 1]) {
      options.sources.push(args[i + 1]);
      i++;
    } else if (args[i] === '--sound') {
      options.sound = true;
    } else if (args[i] === '--no-sound') {
      options.sound = false;
    } else if (args[i] === '--script' && args[i + 1]) {
      options.script = args[i + 1];
      i++;
    }
  }
  return options;
}

function showHelp() {
  console.log(`
${colors.cyan}╔════════════════════════════════════════════════════════════╗${colors.reset}
${colors.cyan}║${colors.reset}           ${colors.bold}log-agg${colors.reset} - 多源日志聚合 CLI                    ${colors.cyan}║${colors.reset}
${colors.cyan}╚════════════════════════════════════════════════════════════╝${colors.reset}

${colors.bold}用法:${colors.reset} log-agg <command> [options]

${colors.bold}命令:${colors.reset}
  ${colors.green}tail <source>${colors.reset}        实时跟踪日志
  ${colors.green}search <pattern>${colors.reset}   全文搜索所有来源
  ${colors.green}aggregate${colors.reset}          同时查看多个来源的日志
  ${colors.green}filter${colors.reset}             按级别过滤日志
  ${colors.green}alert${colors.reset}              关键词实时告警
  ${colors.export}export${colors.reset}             导出日志
  ${colors.green}list, ls${colors.reset}           列出可用日志源
  ${colors.green}help${colors.reset}               显示帮助信息
  ${colors.green}version${colors.reset}            显示版本

${colors.bold}来源格式:${colors.reset}
  ${colors.yellow}file:/var/log/app.log${colors.reset}      本地文件
  ${colors.yellow}docker:container_name${colors.reset}    Docker 容器
  ${colors.yellow}k8s:pod_name${colors.reset}             Kubernetes Pod
  ${colors.yellow}journald:service_name${colors.reset}    systemd 服务

${colors.bold}示例:${colors.reset}
  ${colors.dim}# 实时跟踪 Docker 容器日志${colors.reset}
  log-agg tail docker:myapp

  ${colors.dim}# 搜索所有来源中的错误${colors.reset}
  log-agg search "ERROR" --source docker:myapp --source file:/var/log/syslog

  ${colors.dim}# 聚合多个来源${colors.reset}
  log-agg aggregate --source docker:app1 --source k8s:pod-1 --follow

  ${colors.dim}# 按级别过滤${colors.reset}
  log-agg filter --level error --source docker:myapp

  ${colors.dim}# 关键词告警 (带声音)${colors.reset}
  log-agg alert --pattern "ERROR" --source docker:myapp --sound

  ${colors.dim}# 关键词告警 (自定义脚本)${colors.reset}
  log-agg alert --pattern "CRITICAL" --source k8s:pod-1 --script ./alert-handler.sh

  ${colors.dim}# 导出为 CSV${colors.reset}
  log-agg export --format csv --output logs.csv --source docker:myapp

${colors.bold}选项:${colors.reset}
  --source <source>    指定日志来源 (可多次使用)
  --limit <n>          限制返回行数
  --since <time>       从指定时间开始 (e.g., 1h, 30m, 2024-01-01)
  --follow, -f         持续跟踪新日志
  --level <level>      过滤级别: error, warn, info, debug
  --format <format>    导出格式: json, csv
  --output <file>      导出文件路径
  --pattern <text>     告警关键词 (alert 命令必需)
  --sound              匹配时播放声音 (默认开启)
  --no-sound           禁用声音
  --script <path>      匹配时执行的脚本
`);
}

function showVersion() {
  const pkg = require('../package.json');
  console.log(`${colors.bold}log-agg${colors.reset} v${pkg.version}`);
}

const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  export: '\x1b[38;5;208m'
};

main();
