const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const events = require('events');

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
  gray: '\x1b[90m'
};

const levelColors = {
  error: colors.red,
  warn: colors.yellow,
  warning: colors.yellow,
  info: colors.green,
  debug: colors.blue,
  trace: colors.gray
};

const sourceColors = {
  file: colors.cyan,
  docker: colors.blue,
  k8s: colors.magenta,
  journald: colors.yellow
};

class LogAggregator extends events.EventEmitter {
  constructor() {
    super();
    this.sources = [];
    this.logBuffer = [];
    this.maxBufferSize = 10000;
  }

  parseSource(sourceStr) {
    const match = sourceStr.match(/^(file|docker|k8s|journald):(.*)$/);
    if (!match) {
      throw new Error(`Invalid source format: ${sourceStr}. Use format: type:identifier`);
    }
    return {
      type: match[1],
      identifier: match[2]
    };
  }

  detectLevel(line) {
    const lower = line.toLowerCase();
    if (lower.includes('error') || lower.includes('fatal') || lower.includes('panic')) return 'error';
    if (lower.includes('warn') || lower.includes('warning')) return 'warn';
    if (lower.includes('debug')) return 'debug';
    if (lower.includes('trace')) return 'trace';
    if (lower.includes('info')) return 'info';
    return 'info';
  }

  formatLogEntry(line, source) {
    const timestamp = new Date().toISOString();
    const level = this.detectLevel(line);
    const levelColor = levelColors[level] || colors.reset;
    const sourceColor = sourceColors[source.type] || colors.white;
    
    return {
      timestamp,
      source: `${source.type}:${source.identifier}`,
      level,
      message: line.trim(),
      formatted: `${colors.gray}[${timestamp}]${colors.reset} ${sourceColor}[${source.type}:${source.identifier}]${colors.reset} ${levelColor}[${level.toUpperCase()}]${colors.reset} ${line.trim()}`
    };
  }

  async tail(sourceStr) {
    const source = this.parseSource(sourceStr);
    console.log(`${colors.cyan}→ Tailing ${source.type}:${source.identifier}...${colors.reset}`);
    console.log(`${colors.dim}(Press Ctrl+C to stop)${colors.reset}\n`);

    let child;
    
    try {
      switch (source.type) {
        case 'file':
          child = this.tailFile(source.identifier);
          break;
        case 'docker':
          child = this.tailDocker(source.identifier);
          break;
        case 'k8s':
          child = this.tailK8s(source.identifier);
          break;
        case 'journald':
          child = this.tailJournald(source.identifier);
          break;
      }

      child.stdout.on('data', (data) => {
        const lines = data.toString().split('\n').filter(l => l.trim());
        lines.forEach(line => {
          const entry = this.formatLogEntry(line, source);
          console.log(entry.formatted);
          this.addToBuffer(entry);
        });
      });

      child.stderr.on('data', (data) => {
        console.error(`${colors.red}[${source.type} stderr]${colors.reset} ${data.toString().trim()}`);
      });

      await new Promise((resolve, reject) => {
        child.on('close', (code) => {
          if (code !== 0 && code !== null) {
            reject(new Error(`${source.type} process exited with code ${code}`));
          } else {
            resolve();
          }
        });
        child.on('error', reject);
        
        process.on('SIGINT', () => {
          child.kill();
          resolve();
        });
      });

    } catch (error) {
      throw new Error(`Failed to tail ${sourceStr}: ${error.message}`);
    }
  }

  tailFile(filePath) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }
    return spawn('tail', ['-f', '-n', '50', filePath]);
  }

  tailDocker(container) {
    return spawn('docker', ['logs', '-f', '--tail', '50', container]);
  }

  tailK8s(pod) {
    return spawn('kubectl', ['logs', '-f', '--tail', '50', pod]);
  }

  tailJournald(service) {
    return spawn('journalctl', ['-u', service, '-f', '-n', '50']);
  }

  async search(pattern, options = {}) {
    const { sources = [], limit = 100, since } = options;
    console.log(`${colors.cyan}→ Searching for "${pattern}"...${colors.reset}\n`);

    const results = [];
    const searchPromises = [];

    if (sources.length === 0) {
      console.log(`${colors.yellow}No sources specified. Use --source to specify log sources.${colors.reset}`);
      return;
    }

    for (const sourceStr of sources) {
      searchPromises.push(this.searchSource(sourceStr, pattern, since));
    }

    const allResults = await Promise.all(searchPromises);
    allResults.forEach(sourceResults => {
      results.push(...sourceResults);
    });

    results.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    const limited = results.slice(-limit);

    if (limited.length === 0) {
      console.log(`${colors.yellow}No matches found.${colors.reset}`);
      return;
    }

    console.log(`${colors.green}Found ${results.length} matches (showing ${limited.length}):${colors.reset}\n`);

    limited.forEach(entry => {
      const highlighted = this.highlightPattern(entry.message, pattern);
      const levelColor = levelColors[entry.level] || colors.reset;
      console.log(`${colors.gray}[${entry.timestamp}]${colors.reset} ${colors.cyan}[${entry.source}]${colors.reset} ${levelColor}[${entry.level.toUpperCase()}]${colors.reset} ${highlighted}`);
    });
  }

  highlightPattern(text, pattern) {
    const regex = new RegExp(`(${this.escapeRegex(pattern)})`, 'gi');
    return text.replace(regex, `${colors.bold}$1${colors.reset}`);
  }

  escapeRegex(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  async searchSource(sourceStr, pattern, since) {
    const source = this.parseSource(sourceStr);
    const results = [];

    try {
      let command;
      let args;

      switch (source.type) {
        case 'file':
          if (!fs.existsSync(source.identifier)) return [];
          command = 'grep';
          args = ['-i', pattern, source.identifier];
          break;
        case 'docker':
          command = 'sh';
          args = ['-c', `docker logs ${source.identifier} 2>&1 | grep -i "${pattern}"`];
          break;
        case 'k8s':
          command = 'sh';
          args = ['-c', `kubectl logs ${source.identifier} 2>&1 | grep -i "${pattern}"`];
          break;
        case 'journald':
          command = 'sh';
          const sinceArg = since ? `--since "${since}"` : '';
          args = ['-c', `journalctl -u ${source.identifier} ${sinceArg} --no-pager 2>&1 | grep -i "${pattern}"`];
          break;
      }

      const output = await this.execPromise(command, args);
      const lines = output.split('\n').filter(l => l.trim());

      lines.forEach(line => {
        const entry = this.formatLogEntry(line, source);
        results.push(entry);
      });

    } catch (error) {
    }

    return results;
  }

  execPromise(command, args) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { shell: true });
      let output = '';
      let error = '';

      child.stdout.on('data', (data) => {
        output += data.toString();
      });

      child.stderr.on('data', (data) => {
        error += data.toString();
      });

      child.on('close', (code) => {
        if (code !== 0 && !output) {
          reject(new Error(error || `Command failed with code ${code}`));
        } else {
          resolve(output);
        }
      });
    });
  }

  async aggregate(options = {}) {
    const { sources = [], follow = false } = options;

    if (sources.length === 0) {
      console.log(`${colors.yellow}No sources specified. Use --source to specify log sources.${colors.reset}`);
      return;
    }

    console.log(`${colors.cyan}→ Aggregating logs from ${sources.length} source(s)...${colors.reset}`);
    console.log(`${colors.dim}Sources: ${sources.join(', ')}${colors.reset}`);
    if (follow) {
      console.log(`${colors.dim}(Press Ctrl+C to stop)${colors.reset}`);
    }
    console.log();

    const children = [];

    for (const sourceStr of sources) {
      const source = this.parseSource(sourceStr);
      let child;

      try {
        switch (source.type) {
          case 'file':
            child = this.tailFile(source.identifier);
            break;
          case 'docker':
            child = this.tailDocker(source.identifier);
            break;
          case 'k8s':
            child = this.tailK8s(source.identifier);
            break;
          case 'journald':
            child = this.tailJournald(source.identifier);
            break;
        }

        child.stdout.on('data', (data) => {
          const lines = data.toString().split('\n').filter(l => l.trim());
          lines.forEach(line => {
            const entry = this.formatLogEntry(line, source);
            console.log(entry.formatted);
            this.addToBuffer(entry);
          });
        });

        child.stderr.on('data', (data) => {
          console.error(`${colors.red}[${source.type}:${source.identifier}]${colors.reset} ${data.toString().trim()}`);
        });

        children.push(child);

      } catch (error) {
        console.error(`${colors.red}Failed to start ${sourceStr}: ${error.message}${colors.reset}`);
      }
    }

    if (follow) {
      await new Promise((resolve) => {
        process.on('SIGINT', () => {
          children.forEach(child => child.kill());
          resolve();
        });
      });
    } else {
      await new Promise(resolve => setTimeout(resolve, 5000));
      children.forEach(child => child.kill());
    }
  }

  async filter(options = {}) {
    const { level = 'info', sources = [], limit = 100 } = options;
    console.log(`${colors.cyan}→ Filtering logs by level: ${level}${colors.reset}\n`);

    if (sources.length === 0) {
      console.log(`${colors.yellow}No sources specified. Use --source to specify log sources.${colors.reset}`);
      return;
    }

    const results = [];
    const filterPromises = [];

    for (const sourceStr of sources) {
      filterPromises.push(this.filterSource(sourceStr, level));
    }

    const allResults = await Promise.all(filterPromises);
    allResults.forEach(sourceResults => {
      results.push(...sourceResults);
    });

    results.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    const limited = results.slice(-limit);

    if (limited.length === 0) {
      console.log(`${colors.yellow}No logs found at level: ${level}${colors.reset}`);
      return;
    }

    console.log(`${colors.green}Found ${results.length} ${level} level logs (showing ${limited.length}):${colors.reset}\n`);

    limited.forEach(entry => {
      const levelColor = levelColors[entry.level] || colors.reset;
      console.log(`${colors.gray}[${entry.timestamp}]${colors.reset} ${colors.cyan}[${entry.source}]${colors.reset} ${levelColor}[${entry.level.toUpperCase()}]${colors.reset} ${entry.message}`);
    });
  }

  async filterSource(sourceStr, level) {
    const source = this.parseSource(sourceStr);
    const results = [];

    try {
      let command;
      let args;

      switch (source.type) {
        case 'file':
          if (!fs.existsSync(source.identifier)) return [];
          command = 'grep';
          args = ['-i', level, source.identifier];
          break;
        case 'docker':
          command = 'sh';
          args = ['-c', `docker logs ${source.identifier} 2>&1 | grep -i "${level}"`];
          break;
        case 'k8s':
          command = 'sh';
          args = ['-c', `kubectl logs ${source.identifier} 2>&1 | grep -i "${level}"`];
          break;
        case 'journald':
          command = 'sh';
          args = ['-c', `journalctl -u ${source.identifier} --no-pager 2>&1 | grep -i "${level}"`];
          break;
      }

      const output = await this.execPromise(command, args);
      const lines = output.split('\n').filter(l => l.trim());

      lines.forEach(line => {
        const entry = this.formatLogEntry(line, source);
        if (entry.level === level || (level === 'warn' && entry.level === 'warning')) {
          results.push(entry);
        }
      });

    } catch (error) {
    }

    return results;
  }

  async exportLogs(options = {}) {
    const { format = 'json', output = null, sources = [] } = options;

    if (sources.length === 0) {
      console.log(`${colors.yellow}No sources specified. Use --source to specify log sources.${colors.reset}`);
      return;
    }

    const outputFile = output || `logs-export-${Date.now()}.${format}`;
    console.log(`${colors.cyan}→ Exporting logs to ${outputFile}...${colors.reset}`);

    const allLogs = [];

    for (const sourceStr of sources) {
      const source = this.parseSource(sourceStr);
      try {
        const logs = await this.getSourceLogs(source);
        logs.forEach(line => {
          const entry = this.formatLogEntry(line, source);
          allLogs.push(entry);
        });
      } catch (error) {
        console.error(`${colors.red}Failed to get logs from ${sourceStr}: ${error.message}${colors.reset}`);
      }
    }

    allLogs.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

    let content;
    if (format === 'json') {
      content = JSON.stringify(allLogs, null, 2);
    } else if (format === 'csv') {
      const header = 'timestamp,source,level,message\n';
      const rows = allLogs.map(e => 
        `"${e.timestamp}","${e.source}","${e.level}","${e.message.replace(/"/g, '""')}"`
      ).join('\n');
      content = header + rows;
    } else {
      throw new Error(`Unsupported format: ${format}`);
    }

    fs.writeFileSync(outputFile, content);
    console.log(`${colors.green}✓ Exported ${allLogs.length} log entries to ${outputFile}${colors.reset}`);
  }

  async getSourceLogs(source) {
    let command;
    let args;

    switch (source.type) {
      case 'file':
        if (!fs.existsSync(source.identifier)) return [];
        command = 'cat';
        args = [source.identifier];
        break;
      case 'docker':
        command = 'docker';
        args = ['logs', source.identifier];
        break;
      case 'k8s':
        command = 'kubectl';
        args = ['logs', source.identifier];
        break;
      case 'journald':
        command = 'journalctl';
        args = ['-u', source.identifier, '--no-pager'];
        break;
    }

    const output = await this.execPromise(command, args);
    return output.split('\n').filter(l => l.trim());
  }

  addToBuffer(entry) {
    this.logBuffer.push(entry);
    if (this.logBuffer.length > this.maxBufferSize) {
      this.logBuffer.shift();
    }
  }

  async alert(options = {}) {
    const { pattern, sources = [], count = 1, sound = true, script = null } = options;
    
    if (!pattern) {
      console.error(`${colors.red}Error: --pattern is required for alert${colors.reset}`);
      return;
    }

    if (sources.length === 0) {
      console.log(`${colors.yellow}No sources specified. Use --source to specify log sources.${colors.reset}`);
      return;
    }

    console.log(`${colors.red}╔════════════════════════════════════════════════════════════╗${colors.reset}`);
    console.log(`${colors.red}║${colors.reset}         ${colors.bold}${colors.red}ALERT MODE: Monitoring for "${pattern}"${colors.reset}                    ${colors.red}║${colors.reset}`);
    console.log(`${colors.red}╚════════════════════════════════════════════════════════════╝${colors.reset}`);
    console.log(`${colors.cyan}→ Watching ${sources.length} source(s) for matches...${colors.reset}`);
    console.log(`${colors.dim}(Press Ctrl+C to stop)${colors.reset}\n`);

    const children = [];
    const matches = [];
    let matchCount = 0;

    for (const sourceStr of sources) {
      const source = this.parseSource(sourceStr);
      let child;

      try {
        switch (source.type) {
          case 'file':
            child = this.tailFile(source.identifier);
            break;
          case 'docker':
            child = this.tailDocker(source.identifier);
            break;
          case 'k8s':
            child = this.tailK8s(source.identifier);
            break;
          case 'journald':
            child = this.tailJournald(source.identifier);
            break;
        }

        const regex = new RegExp(this.escapeRegex(pattern), 'i');

        child.stdout.on('data', (data) => {
          const lines = data.toString().split('\n').filter(l => l.trim());
          lines.forEach(line => {
            if (regex.test(line)) {
              matchCount++;
              const entry = this.formatLogEntry(line, source);
              matches.push(entry);
              
              // Alert output
              console.log(`${colors.red}${colors.bold}🚨 ALERT!${colors.reset} Match #${matchCount}`);
              console.log(`${colors.gray}[${entry.timestamp}]${colors.reset} ${colors.cyan}[${entry.source}]${colors.reset} ${colors.red}[${entry.level.toUpperCase()}]${colors.reset}`);
              console.log(`${colors.yellow}${this.highlightPattern(line, pattern)}${colors.reset}`);
              console.log();

              // Play sound if enabled
              if (sound) {
                this.playAlertSound();
              }

              // Execute custom script if provided
              if (script) {
                this.runAlertScript(script, entry);
              }
            }
          });
        });

        child.stderr.on('data', (data) => {
          // Suppress stderr during alert mode to reduce noise
        });

        children.push(child);

      } catch (error) {
        console.error(`${colors.red}Failed to start ${sourceStr}: ${error.message}${colors.reset}`);
      }
    }

    if (children.length === 0) {
      console.log(`${colors.red}No sources could be started. Exiting.${colors.reset}`);
      return;
    }

    console.log(`${colors.green}Monitoring active... waiting for matches${colors.reset}\n`);

    await new Promise((resolve) => {
      process.on('SIGINT', () => {
        console.log(`\n${colors.yellow}Alert mode stopped. Total matches: ${matchCount}${colors.reset}`);
        children.forEach(child => child.kill());
        resolve();
      });
    });
  }

  playAlertSound() {
    // Terminal bell character
    process.stdout.write('\x07');
  }

  runAlertScript(scriptPath, entry) {
    try {
      const { spawn } = require('child_process');
      const child = spawn(scriptPath, [entry.message, entry.source, entry.level], {
        shell: true,
        stdio: 'ignore'
      });
      child.unref();
    } catch (error) {
      console.error(`${colors.red}Failed to run alert script: ${error.message}${colors.reset}`);
    }
  }

  async listSources() {
    console.log(`${colors.cyan}╔════════════════════════════════════════════════════════════╗${colors.reset}`);
    console.log(`${colors.cyan}║${colors.reset}           ${colors.bold}可用日志源检测${colors.reset}                              ${colors.cyan}║${colors.reset}`);
    console.log(`${colors.cyan}╚════════════════════════════════════════════════════════════╝${colors.reset}\n`);

    console.log(`${colors.bold}Docker 容器:${colors.reset}`);
    try {
      const dockerPs = await this.execPromise('docker', ['ps', '--format', '{{.Names}}']);
      const containers = dockerPs.split('\n').filter(c => c.trim());
      if (containers.length > 0) {
        containers.forEach(c => console.log(`  ${colors.green}docker:${c}${colors.reset}`));
      } else {
        console.log(`  ${colors.dim}未找到运行中的容器${colors.reset}`);
      }
    } catch (e) {
      console.log(`  ${colors.red}Docker 不可用${colors.reset}`);
    }

    console.log(`\n${colors.bold}Kubernetes Pods:${colors.reset}`);
    try {
      const k8sPods = await this.execPromise('kubectl', ['get', 'pods', '--no-headers', '-o', 'custom-columns=:metadata.name']);
      const pods = k8sPods.split('\n').filter(p => p.trim());
      if (pods.length > 0) {
        pods.forEach(p => console.log(`  ${colors.green}k8s:${p}${colors.reset}`));
      } else {
        console.log(`  ${colors.dim}未找到 Pods${colors.reset}`);
      }
    } catch (e) {
      console.log(`  ${colors.red}kubectl 不可用${colors.reset}`);
    }

    console.log(`\n${colors.bold}systemd 服务:${colors.reset}`);
    try {
      const services = await this.execPromise('systemctl', ['list-units', '--type=service', '--no-pager', '--no-legend']);
      const serviceList = services.split('\n')
        .filter(s => s.trim())
        .map(s => s.split(' ')[0])
        .filter(s => s.endsWith('.service'))
        .slice(0, 10);
      if (serviceList.length > 0) {
        serviceList.forEach(s => console.log(`  ${colors.green}journald:${s}${colors.reset}`));
      } else {
        console.log(`  ${colors.dim}未找到服务${colors.reset}`);
      }
    } catch (e) {
      console.log(`  ${colors.red}systemctl 不可用${colors.reset}`);
    }

    console.log(`\n${colors.bold}常见日志文件:${colors.reset}`);
    const commonLogs = [
      '/var/log/syslog',
      '/var/log/messages',
      '/var/log/auth.log',
      '/var/log/kern.log',
      '/var/log/daemon.log',
      '/var/log/nginx/access.log',
      '/var/log/nginx/error.log',
      '/var/log/apache2/access.log',
      '/var/log/apache2/error.log'
    ];
    commonLogs.forEach(log => {
      if (fs.existsSync(log)) {
        console.log(`  ${colors.green}file:${log}${colors.reset}`);
      }
    });
  }
}

module.exports = LogAggregator;
