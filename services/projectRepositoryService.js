"use strict";

/**
 * P9 — GitHub repositories of a project (name + link).
 *
 * The list replaces the old free-text "GitHub links" box. projects.github_repos
 * is kept in step (one URL per line) for pages that still read it.
 */

const ProjectRepository = require("../models/ProjectRepository");

// "https://github.com/acme/portal-api" → "portal-api"
function nameFromUrl(url, index) {
  const parts = String(url).replace(/\/+$/, "").split("/").filter(Boolean);
  const last = parts[parts.length - 1] || "";
  const name = last && !/^github\.com$/i.test(last) ? last : `Repository ${index + 1}`;
  return name.slice(0, 100);
}

// Old one-URL-per-line text → [{ name, url }]
function fromLegacyText(text) {
  const urls = [
    ...new Set(
      String(text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  return urls.map((url, index) => ({ name: nameFromUrl(url, index), url }));
}

async function listRepositories(projectId, transaction) {
  const rows = await ProjectRepository.findAll({
    where: { projectId },
    order: [
      ["position", "ASC"],
      ["id", "ASC"],
    ],
    transaction,
  });

  return rows.map((row) => ({ uuid: row.uuid, name: row.name, url: row.url }));
}

/**
 * Replace the project's list with `items` ([{ name, url }], already validated)
 * and keep projects.github_repos in step.
 */
async function saveRepositories(project, items, transaction) {
  await ProjectRepository.destroy({ where: { projectId: project.id }, transaction });

  if (items.length) {
    await ProjectRepository.bulkCreate(
      items.map((item, index) => ({
        companyId: project.companyId,
        projectId: project.id,
        name: String(item.name).trim().replace(/\s+/g, " "),
        url: String(item.url).trim(),
        position: index,
      })),
      { transaction },
    );
  }

  const githubRepos = items.map((item) => String(item.url).trim()).join("\n") || null;
  await project.update({ githubRepos }, { transaction });
}

module.exports = {
  nameFromUrl,
  fromLegacyText,
  listRepositories,
  saveRepositories,
};
