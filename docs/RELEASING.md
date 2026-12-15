# Tauri 0.5 发布流程

ui-ts/package.json 是版本入口。同步修改 package-lock.json、src-tauri/Cargo.toml、Cargo.lock 和 tauri.conf.json；scripts/get-version.ps1 校验版本及 vX.Y.Z 标签。根目录和 Tauri 是两个独立 Rust workspace。

按 README 的顺序执行锁定构建、媒体和后台测试，再使用 WiX 6.0.2 构造每用户 MSI。Tauri 内置 bundle 有意关闭，安装与升级由现有 WiX UpgradeCode 负责。默认输出目录 artifacts/tauri-app 必须为空或只含本版五项发布文件。源码归档采用显式白名单，不含依赖目录、target、前端 dist 或本地测试缓存。

.github/workflows/build.yml 为普通分支与 PR 构建检查产物；匹配版本的标签或显式发布请求才进入 GitHub 发布任务。发布前检查 SHA256SUMS.txt，在隔离 Windows 测试机完成启动、升级、卸载和文件关联测试。test-release-scripts.ps1 使用内存模拟，不发布任何内容。
