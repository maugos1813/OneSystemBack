import { defineRailway, github, project, service } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "OneSystemBack";
export default defineRailway(() => {
  const OneSystemBack = service("OneSystemBack", {
    source: github("onesystec/OneSystemBack", { branch: "Maudev", checkSuites: false }),
    build: { buildEnvironment: "V3", builder: "DOCKERFILE", dockerfilePath: "Dockerfile" },
    healthcheck: "/health",
    healthcheckTimeout: 30,
    replicas: { "us-west2": 1 },
    networking: { privateNetworkEndpoint: "onesystemback", tcpProxies: { "5027": {} } },
  });

  return project("perpetual-peace", {
    variables: { managed: false },
    resources: [OneSystemBack],
  });
});
