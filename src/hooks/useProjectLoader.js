import { getRepoCode } from '../api';

function applyRepositoryData(data, setters) {
  setters.setRepoData(data);
  setters.setCodeFiles(data.coreContents);
  setters.setFileContents(Object.fromEntries(
    data.coreContents.map((file) => [file.path, file.content]),
  ));
}

export function createProjectLoader(setters) {
  const {
    setSelectedRepo,
    setLoading,
    setError,
    setLoadingStatus,
    setShowTour,
    setTourStep,
    resetProjectState,
  } = setters;

  const handleSelectRepo = async (repo) => {
    resetProjectState();
    setSelectedRepo(repo);
    setLoading(true);
    setError('');

    try {
      const data = await getRepoCode(repo.owner.login, repo.name, setLoadingStatus);
      applyRepositoryData(data, setters);
      if (!localStorage.getItem('tourCompleted')) {
        setShowTour(true);
        setTourStep(0);
      }
      return data;
    } catch (error) {
      setError(error.message || '获取代码失败，请选择其他项目');
      setSelectedRepo(null);
      return null;
    } finally {
      setLoading(false);
      setLoadingStatus('');
    }
  };

  return { handleSelectRepo };
}
